/* Deterministic engine for Google Apps Script V8. No service access here.
   Host supplies local timestamp conversions and SHA-256. */
const DS_START = "2027-01-01";
const DS_DAYS = ["Sonntag","Montag","Dienstag","Mittwoch","Donnerstag","Freitag","Samstag"];
const DS_METRICS = ["span_minutes","official_shift_minutes","work_minutes","driving_minutes","paid_minutes","unpaid_minutes","total_meters","revenue_meters","deadhead_meters","trip_count","deadhead_count","pause_minutes","stationary_minutes","interruption_minutes","movement_minutes","other_minutes","weighted_minutes"];
const DS_LABELS = {ruhe:"free",urlaub:"vacation",u:"vacation",krank:"sick",krankheit:"sick",kon:"sick",krankgeschrieben:"sick"};
function dsCanonical(v) {
  if(v===null || typeof v!=="object") return JSON.stringify(v);
  if(Array.isArray(v)) return "["+v.map(dsCanonical).join(",")+"]";
  return "{"+Object.keys(v).sort().map(k=>JSON.stringify(k)+":"+dsCanonical(v[k])).join(",")+"}";
}
function dsHash(v, env){return env.hash(dsCanonical(v));}
function dsNull(){return Object.fromEntries(DS_METRICS.map(k=>[k,null]));}
function dsDay(d){if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||new Date(d+"T00:00:00Z").toISOString().slice(0,10)!==d)throw Error("bad date");return d;}
function dsAddDay(d,n){return new Date(Date.parse(dsDay(d)+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);}
function dsDays(a,b){dsDay(a);dsDay(b);if(a>b)throw Error("reversed range");let x=[];for(let d=a;d<=b;d=dsAddDay(d,1))x.push(d);return x;}
function dsWeek(d){return DS_DAYS[new Date(dsDay(d)+"T00:00:00Z").getUTCDay()];}
function dsClock(s){if(!/^\d{2}:\d{2}$/.test(s))throw Error("bad clock");let [h,m]=s.split(":").map(Number);if(h>24||m>59||(h===24&&m))throw Error("bad clock");return h*60+m;}
function dsHM(s){if(s==null)return null;if(!/^\d+\.\d{2}$/.test(String(s)))throw Error("bad H.MM");let [h,m]=String(s).split(".").map(Number);if(m>=60)throw Error("bad H.MM minutes");return 60*h+m;}
function dsMeters(s){if(s==null)return null;let m=/^(\d+)(?:\.(\d{1,3}))?$/.exec(String(s));if(!m)throw Error("bad km");let n=Number(m[1])*1000+Number((m[2]||"").padEnd(3,"0"));if(!Number.isSafeInteger(n))throw Error("bad km");return n;}
function dsRecord(day,e,m,masterSHA,g,geoSHA,env){
  let title=e.summary.trim(),p=dsNull(),r={date:day,weekday:dsWeek(day),assignment:title,kind:"unknown",duty_number:null,variant:null,quality:"unresolved",planned:p,actual:dsNull(),actual_status:"not_observed",lines:null,lines_complete:false,issues:[],evidence:{calendar_event_id:e.id,calendar_etag:e.etag??null,calendar_updated:e.updated??null,calendar_digest:dsHash(Object.fromEntries(["id","summary","start","end","description","start_date","end_date"].map(k=>[k,e[k]??null])),env)}};
  if(e.start_date){r.kind=DS_LABELS[title.toLowerCase()]||"unknown";r.quality="calendar_only";if(r.kind==="unknown")r.issues.push("UNCLASSIFIED_ALL_DAY");return r;}
  let st=env.local(e.start),en=env.local(e.end),secs=(Date.parse(e.end)-Date.parse(e.start))/1000;
  if(!Number.isFinite(secs)||secs<=0||secs%60||e.end_time_unspecified)throw Error("invalid span");
  r.start=st;r.end=en;p.span_minutes=secs/60;
  if(!/^\d{7}$/.test(title)){r.issues.push("UNCLASSIFIED_TIMED_EVENT");return r;}
  r.kind="duty";r.duty_number=title;
  let key=m.calendar_index[day]?.[title],d=m.duties[key];
  if(!d||d.operational_status!=="SOURCE_GEOMETRY_LABEL_CONTINUITY_PASS"||!d.valid_dates?.includes(day)||String(d.duty_id)!==title){r.issues.push("NO_ACCEPTED_EXACT_VARIANT");return r;}
  r.variant=key;
  let desc=(e.description||"").replace(/\nDienstplan-Calendar DAILY_OVERRIDE$/,""),offset=(Date.parse(en.slice(0,10)+"T00:00:00Z")-Date.parse(st.slice(0,10)+"T00:00:00Z"))/86400000;
  if(st.slice(11,16)!==d.start||en.slice(11,16)!==d.end||offset!==(d.end_day_offset||0)||desc!==d.description){r.issues.push("CALENDAR_MASTER_MISMATCH");return r;}
  r.quality="matched_plan";r.evidence.master_sha256=masterSHA;r.evidence.variant_digest=dsHash(d,env);
  if(d.source_correction){if(!d.source_correction.owner_authorized)throw Error("unapproved correction");r.quality="provisional_corrected_plan";r.evidence.correction=Object.fromEntries(["source_sha256","source_valid_date","scope"].map(k=>[k,d.source_correction[k]??null]));}
  let o=d.official;r.official_raw=o;r.financial_status=d.financial_status??null;
  Object.assign(p,{total_meters:dsMeters(o.km),official_shift_minutes:dsHM(o.shift),paid_minutes:dsHM(o.paid),driving_minutes:dsHM(o.driving),pause_minutes:dsHM(o.pause),other_minutes:dsHM(o.other),weighted_minutes:dsHM(o.weighted)});
  let cursor=dsClock(d.start),end=dsClock(d.end)+1440*(d.end_day_offset||0),kinds={trip:0,non_revenue:0,stationary:0},mins={trip:0,non_revenue:0,stationary:0},lines=[],unresolved=0,v=g?.variants?.[key]||{},direct=v.direct_pdf||{};
  for(let a of d.activities||[]){
    let b=dsClock(a.start),c=dsClock(a.end);while(b<cursor)b+=1440;while(c<b)c+=1440;
    if(b!==cursor||c>end||c===b||!(a.kind in kinds))throw Error("invalid timeline");
    cursor=c;kinds[a.kind]++;mins[a.kind]+=c-b;
    if(a.kind==="stationary"&&a.minutes!==c-b)throw Error("stationary duration mismatch");
    if(a.kind==="trip"){
      let line=a.line;
      if(!line){
        let raw=/^[A-Z]*(\d{7}|\d{3})\*?$/.exec(String(a.raw_code||"")),matches=(direct.trips||[]).filter(t=>raw&&(raw[1].length===7?String(t.trip_id)===raw[1]:String(t.trip_id).slice(-3)===raw[1])&&t.origin===a.origin&&t.destination===a.destination&&t.stops?.length&&t.stops[0].time===a.start&&t.stops[t.stops.length-1].time===a.end&&t.line);
        if(v.direct_selection==="unique"&&matches.length===1){line=matches[0].line;r.evidence.geography_sha256=geoSHA;r.evidence.geography_pdf_sha256=direct.sha256??null;}
      }
      if(line)lines.push(String(line));else unresolved++;
    }
  }
  if(!d.activities?.length||cursor!==end)throw Error("incomplete timeline");
  Object.assign(p,{trip_count:kinds.trip,deadhead_count:kinds.non_revenue,stationary_minutes:mins.stationary,movement_minutes:mins.trip+mins.non_revenue});
  r.lines=lines.length?[...new Set(lines)].sort():null;r.lines_complete=unresolved===0;r.line_unresolved_trips=unresolved;
  if(unresolved)r.issues.push("PARTIAL_LINE_COVERAGE");return r;
}
function dsBuild(events,m,mSHA,g,gSHA,start,end,env){
  if(m.metadata?.status!=="PRODUCTION_AUTHORIZED")throw Error("master not accepted");
  const groups={},out={};for(const e of events){
    if(e.status!=="confirmed")continue;
    const dates=e.start_date?dsDays(e.start_date,dsAddDay(e.end_date,-1)):[env.local(e.start).slice(0,10)];
    for(const day of dates)if(day>=start&&day>=DS_START&&day<=end)(groups[day]||(groups[day]=[])).push(e);
  }
  for(const day of Object.keys(groups).sort()){
    const es=groups[day],base={date:day,weekday:dsWeek(day),quality:"unresolved",planned:dsNull(),actual:dsNull(),actual_status:"not_observed"};
    if(es.length!==1){out[day]={...base,kind:"conflict",issues:["MULTIPLE_EVENTS"],evidence:{event_ids:es.map(e=>e.id).sort()}};continue;}
    try {out[day]=dsRecord(day,es[0],m,mSHA,g,gSHA,env);}
    catch(err){out[day]={...base,kind:"unknown",issues:["SOURCE_VALIDATION_FAILED"],evidence:{event_id:es[0].id??null}};}
  }
  return out;
}
function dsValidate(ledger,env){
  if(!Object.keys(ledger).length)return;
  if(ledger.schema_version!==1||!ledger.days||Array.isArray(ledger.days))throw Error("invalid ledger");
  for(let [day,h] of Object.entries(ledger.days)){
    dsDay(day);if(day<DS_START||!h.length)throw Error("invalid day");
    h.forEach((v,i)=>{if(v.revision!==i+1||v.record.date!==day||v.fingerprint!==dsHash(v.record,env))throw Error("ledger integrity error");});
  }
}
function dsMerge(ledger,records,capturedAt,env){
  dsValidate(ledger,env);if(!Number.isFinite(Date.parse(capturedAt)))throw Error("bad capture time");
  let result=JSON.parse(JSON.stringify(ledger));if(result.schema_version==null)result.schema_version=1;if(result.days==null)result.days={};let changed=Object.keys(ledger).length===0;
  for(let [day,rec] of Object.entries(records)){
    let h=result.days[day]||(result.days[day]=[]),fp=dsHash(rec,env);
    if(h.length&&h[h.length-1].fingerprint===fp)continue;
    let prev=[...h].reverse().find(x=>["matched_plan","provisional_corrected_plan","calendar_only"].includes(x.record.quality));
    h.push({revision:h.length+1,captured_at:capturedAt,fingerprint:fp,record:rec,previous_reliable_revision:prev?.revision??null});changed=true;
  }
  if(changed){result.parent_digest=Object.keys(ledger).length?dsHash(ledger,env):null;result.captured_at=capturedAt;}
  return result;
}
function dsHead(snapshots,env){
  if(!snapshots.length)return {};
  let idx=new Map(),refs=new Set();for(let l of snapshots){dsValidate(l,env);idx.set(dsHash(l,env),l);}
  for(let [fp,l] of idx){let p=l.parent_digest;if(p!==null){if(!idx.has(p)||p===fp)throw Error("invalid parent");refs.add(p);for(let [d,h] of Object.entries(idx.get(p).days))if(dsCanonical(l.days[d]?.slice(0,h.length))!==dsCanonical(h))throw Error("history changed");}}
  let heads=[...idx.keys()].filter(k=>!refs.has(k));if(heads.length!==1)throw Error("archive fork");
  let seen=new Set(),p=heads[0];while(p!==null){if(seen.has(p))throw Error("archive cycle");seen.add(p);p=idx.get(p).parent_digest;}if(seen.size!==idx.size)throw Error("disconnected archive");
  return idx.get(heads[0]);
}
function dsReport(ledger,start,end,env){
  dsValidate(ledger,env);
  let dates=dsDays(start,end),counts={duty:0,free:0,vacation:0,sick:0,unknown:0,conflict:0,missing:0},metrics=Object.fromEntries(DS_METRICS.map(k=>[k,{known_sum:0,known_days:0,unknown_days:0}])),issues={},partial=[],lineDays={},changed=[],missing=[];
  for(let day of dates){let h=ledger.days?.[day];if(!h){counts.missing++;missing.push(day);continue;}
    let r=h[h.length-1].record;counts[r.kind]++;if(h.length>1)changed.push(day);
    if(r.kind==="duty"){for(let l of r.lines||[])lineDays[l]=(lineDays[l]||0)+1;if(!r.lines_complete)partial.push(day);}
    if(r.issues.length)issues[day]=r.issues;if(["free","vacation","sick"].includes(r.kind))continue;
    for(let k of DS_METRICS){let c=metrics[k],v=r.planned[k];if(v==null)c.unknown_days++;else {c.known_days++;c.known_sum+=v;}}
  }
  for(let c of Object.values(metrics)){c.unknown_days+=counts.missing;if(!c.known_days)c.known_sum=null;c.complete_total=c.unknown_days===0?c.known_sum:null;}
  return {start,end,calendar_days:dates.length,day_counts:counts,changed_dates:changed,missing_dates:missing,line_days:lineDays,line_partial_dates:partial,metrics,issues,actual_status:"not_observed",note:"planned only; known sums are partial when unknown_days > 0"};
}
