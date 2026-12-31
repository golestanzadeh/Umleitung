/* Deterministic engine for Google Apps Script V8. No service access here.
   Host supplies local timestamp conversions and SHA-256. */
const DS_START = "2027-01-01";
const DS_DAYS = ["Sonntag","Montag","Dienstag","Mittwoch","Donnerstag","Freitag","Samstag"];
const DS_METRICS = ["span_minutes","driving_minutes","paid_minutes","total_meters","pause_minutes","stationary_minutes"];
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
function dsRecord(day,e,m,masterSHA,env){
  let title=e.summary.trim(),p=dsNull(),r={date:day,weekday:dsWeek(day),assignment:null,kind:"unknown",duty_number:null,variant:null,quality:"unresolved",planned:p,actual:dsNull(),actual_status:"not_observed",issues:[],evidence:{calendar_event_id:e.id,calendar_etag:e.etag??null,calendar_updated:e.updated??null,calendar_digest:dsHash(Object.fromEntries(["id","summary","start","end","description","start_date","end_date"].map(k=>[k,e[k]??null])),env)}};
  if(e.start_date){r.kind=DS_LABELS[title.toLowerCase()]||"unknown";r.quality="calendar_only";r.assignment=r.kind;if(r.kind==="unknown")r.issues.push("UNCLASSIFIED_ALL_DAY");return r;}
  let st=env.local(e.start),en=env.local(e.end),secs=(Date.parse(e.end)-Date.parse(e.start))/1000;
  if(!Number.isFinite(secs)||secs<=0||secs%60||e.end_time_unspecified)throw Error("invalid span");
  if(!/^\d{7}$/.test(title)){r.issues.push("UNCLASSIFIED_TIMED_EVENT");return r;}
  r.kind="duty";r.duty_number=title;r.assignment=title;r.start=st;p.span_minutes=secs/60;
  let key=m.calendar_index[day]?.[title],d=m.duties[key];
  if(!d||d.operational_status!=="SOURCE_GEOMETRY_LABEL_CONTINUITY_PASS"||!d.valid_dates?.includes(day)||String(d.duty_id)!==title){r.issues.push("NO_ACCEPTED_EXACT_VARIANT");return r;}
  r.variant=key;
  let desc=(e.description||"").replace(/\nDienstplan-Calendar DAILY_OVERRIDE$/,""),offset=(Date.parse(en.slice(0,10)+"T00:00:00Z")-Date.parse(st.slice(0,10)+"T00:00:00Z"))/86400000;
  if(st.slice(11,16)!==d.start||en.slice(11,16)!==d.end||offset!==(d.end_day_offset||0)||desc!==d.description){r.issues.push("CALENDAR_MASTER_MISMATCH");return r;}
  r.quality="matched_plan";r.evidence.master_sha256=masterSHA;r.evidence.variant_digest=dsHash(d,env);
  if(d.source_correction){if(!d.source_correction.owner_authorized)throw Error("unapproved correction");r.quality="provisional_corrected_plan";r.evidence.correction=Object.fromEntries(["source_sha256","source_valid_date","scope"].map(k=>[k,d.source_correction[k]??null]));}
  let o=d.official;
  Object.assign(p,{total_meters:dsMeters(o.km),paid_minutes:dsHM(o.paid),driving_minutes:dsHM(o.driving),pause_minutes:dsHM(o.pause)});
  // Read end time and activity times transiently for validation; do not persist
  // end time, route details, journey counts or distance splits.
  let cursor=dsClock(d.start),end=dsClock(d.end)+1440*(d.end_day_offset||0),stationary=0;
  for(let a of d.activities||[]){
    let b=dsClock(a.start),c=dsClock(a.end);while(b<cursor)b+=1440;while(c<b)c+=1440;
    if(b!==cursor||c>end||c===b||!["trip","non_revenue","stationary"].includes(a.kind))throw Error("invalid timeline");
    cursor=c;
    if(a.kind==="stationary"){if(a.minutes!==c-b)throw Error("stationary duration mismatch");stationary+=c-b;}
  }
  if(!d.activities?.length||cursor!==end)throw Error("incomplete timeline");
  p.stationary_minutes=stationary;
  return r;
}
function dsBuild(events,m,mSHA,start,end,env){
  if(m.metadata?.status!=="PRODUCTION_AUTHORIZED")throw Error("master not accepted");
  const groups={},out={};for(const e of events){
    if(e.status!=="confirmed")continue;
    const dates=e.start_date?dsDays(e.start_date,dsAddDay(e.end_date,-1)):[env.local(e.start).slice(0,10)];
    for(const day of dates)if(day>=start&&day>=DS_START&&day<=end)(groups[day]||(groups[day]=[])).push(e);
  }
  for(const day of Object.keys(groups).sort()){
    const es=groups[day],base={date:day,weekday:dsWeek(day),quality:"unresolved",planned:dsNull(),actual:dsNull(),actual_status:"not_observed"};
    if(es.length!==1){out[day]={...base,kind:"conflict",issues:["MULTIPLE_EVENTS"],evidence:{event_ids:es.map(e=>e.id).sort()}};continue;}
    try {out[day]=dsRecord(day,es[0],m,mSHA,env);}
    catch(err){out[day]={...base,kind:"unknown",issues:["SOURCE_VALIDATION_FAILED"],evidence:{event_id:es[0].id??null}};}
  }
  return out;
}
function dsValidateRecord(r){
  const allowed=new Set(["date","weekday","assignment","kind","duty_number","variant","quality","planned","actual","actual_status","issues","evidence","start"]);
  if(Object.keys(r).some(k=>!allowed.has(k)))throw Error("unexpected record field");
  for(let name of ["planned","actual"]){
    const p=r[name];if(!p||Object.keys(p).length!==DS_METRICS.length||DS_METRICS.some(k=>!Object.prototype.hasOwnProperty.call(p,k)))throw Error("metric allowlist mismatch");
    if(Object.values(p).some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0)))throw Error("bad metric value");
  }
  const ev=new Set(["calendar_event_id","calendar_etag","calendar_updated","calendar_digest","master_sha256","variant_digest","correction","event_ids","event_id"]);
  if(!r.evidence||Object.keys(r.evidence).some(k=>!ev.has(k)))throw Error("unexpected evidence field");
  if(r.evidence.correction&&Object.keys(r.evidence.correction).some(k=>!["source_sha256","source_valid_date","scope"].includes(k)))throw Error("unexpected correction field");
}
function dsValidate(ledger,env){
  if(!Object.keys(ledger).length)return;
  if(ledger.schema_version!==2||!ledger.days||Array.isArray(ledger.days))throw Error("invalid ledger");
  for(let [day,h] of Object.entries(ledger.days)){
    dsDay(day);if(day<DS_START||!h.length)throw Error("invalid day");
    h.forEach((v,i)=>{if(v.revision!==i+1||v.record.date!==day||v.fingerprint!==dsHash(v.record,env))throw Error("ledger integrity error");dsValidateRecord(v.record);});
  }
}
function dsMerge(ledger,records,capturedAt,env){
  dsValidate(ledger,env);if(!Number.isFinite(Date.parse(capturedAt)))throw Error("bad capture time");
  let result=JSON.parse(JSON.stringify(ledger));if(result.schema_version==null)result.schema_version=2;if(result.days==null)result.days={};let changed=Object.keys(ledger).length===0;
  for(let [day,rec] of Object.entries(records)){
    dsValidateRecord(rec);let h=result.days[day]||(result.days[day]=[]),fp=dsHash(rec,env);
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
  let dates=dsDays(start,end),counts={duty:0,free:0,vacation:0,sick:0,unknown:0,conflict:0,missing:0},metrics=Object.fromEntries(DS_METRICS.map(k=>[k,{known_sum:0,known_days:0,unknown_days:0}])),issues={},changed=[],missing=[];
  for(let day of dates){let h=ledger.days?.[day];if(!h){counts.missing++;missing.push(day);continue;}
    let r=h[h.length-1].record;counts[r.kind]++;if(h.length>1)changed.push(day);
    if(r.issues.length)issues[day]=r.issues;if(["free","vacation","sick"].includes(r.kind))continue;
    for(let k of DS_METRICS){let c=metrics[k],v=r.planned[k];if(v==null)c.unknown_days++;else {c.known_days++;c.known_sum+=v;}}
  }
  for(let c of Object.values(metrics)){c.unknown_days+=counts.missing;if(!c.known_days)c.known_sum=null;c.complete_total=c.unknown_days===0?c.known_sum:null;}
  return {start,end,calendar_days:dates.length,day_counts:counts,changed_dates:changed,missing_dates:missing,metrics,issues,actual_status:"not_observed",note:"planned driving duties only; unknown/conflict/missing days are not classified as work or zero"};
}
