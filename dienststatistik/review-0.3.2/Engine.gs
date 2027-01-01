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

// Explicit training patterns only. Unknown timed entries stay unresolved.
function dsTraining(e,env){
  if(e.start_date||!(/^(?:UVV-Online(?:,.*)?|UVV-SL|SL|Seminar Lehrgang|MDS|RVS\/BRN\/SBG-Modulschulung)$/i.test(e.summary.trim())))return null;
  let secs=(Date.parse(e.end)-Date.parse(e.start))/1000;
  if(!Number.isFinite(secs)||secs<=0||secs%60||e.end_time_unspecified)throw Error("invalid training interval");
  return {calendar_event_id:e.id,calendar_digest:dsHash(Object.fromEntries(["id","summary","start","end","description"].map(k=>[k,e[k]??null])),env),duration_minutes:secs/60};
}
function dsDayRecords(day,es,m,mSHA,env,base){
  const conflict=(issue)=>({...base,kind:"conflict",issues:[issue],evidence:{event_ids:es.map(e=>e.id).sort()}});
  const timed=es.filter(e=>!e.start_date), allDay=es.filter(e=>e.start_date);
  if(allDay.length)return es.length===1?dsRecord(day,es[0],m,mSHA,env):conflict("MULTIPLE_EVENTS");
  // Sort, validate intervals and reject overlap/duplicate rather than double count.
  const sorted=[...timed].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)||String(a.id).localeCompare(String(b.id)));
  for(let i=0;i<sorted.length;i++){
    const e=sorted[i],a=Date.parse(e.start),b=Date.parse(e.end);
    if(!Number.isFinite(a)||!Number.isFinite(b)||b<=a||e.end_time_unspecified)return conflict("INVALID_TIMED_EVENT");
    if(i&&a<Date.parse(sorted[i-1].end))return conflict("MULTIPLE_EVENTS");
  }
  let duties=[],training=[];
  for(const e of sorted){
    if(/^\d{7}$/.test(e.summary.trim()))duties.push(dsRecord(day,e,m,mSHA,env));
    else {
      const t=dsTraining(e,env);
      if(!t)return es.length===1?dsRecord(day,e,m,mSHA,env):conflict("UNCLASSIFIED_MULTIPLE_EVENTS");
      training.push(t);
    }
  }
  if(duties.length===1&&!training.length)return duties[0]; // retain exact historical single-duty shape
  if(!duties.length)return {...base,assignment:"training",kind:"duty",duty_number:null,variant:null,quality:"calendar_only",issues:["TRAINING_METRICS_NOT_AVAILABLE"],evidence:{training_events:training}};
  // Distinct driving assignments must resolve to exact date variants. A duplicate number is ambiguous.
  const numbers=duties.map(r=>r.duty_number);
  if(new Set(numbers).size!==numbers.length)return conflict("DUPLICATE_DUTY_NUMBER");
  const issues=[...new Set(duties.flatMap(r=>r.issues))];
  if(training.length)issues.push("TRAINING_PAID_TIME_NOT_INCLUDED");
  if(duties.length===1){
    const r=duties[0];return {...r,issues,evidence:{...r.evidence,training_events:training}};
  }
  let p=dsNull();
  for(const k of DS_METRICS)if(duties.every(r=>r.planned[k]!==null))p[k]=duties.reduce((sum,r)=>sum+r.planned[k],0);
  const quality=duties.some(r=>r.quality==="unresolved")?"unresolved":duties.some(r=>r.quality==="provisional_corrected_plan")?"provisional_corrected_plan":"matched_plan";
  return {...base,assignment:numbers.join("+"),kind:"duty",duty_number:null,duty_numbers:numbers,variant:null,quality,planned:p,start:duties[0].start,issues,evidence:{duty_components:duties.map(r=>({duty_number:r.duty_number,variant:r.variant,evidence:r.evidence})),...(training.length?{training_events:training}:{})}};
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
    try {out[day]=dsDayRecords(day,es,m,mSHA,env,base);}
    catch(err){out[day]={...base,kind:"unknown",issues:["SOURCE_VALIDATION_FAILED"],evidence:es.length===1?{event_id:es[0].id??null}:{event_ids:es.map(x=>x.id).sort()}};}
  }
  return out;
}
function dsValidateRecord(r){
  const allowed=new Set(["date","weekday","assignment","kind","duty_number","variant","quality","planned","actual","actual_status","issues","evidence","start","duty_numbers"]);
  if(Object.keys(r).some(k=>!allowed.has(k)))throw Error("unexpected record field");
  for(let name of ["planned","actual"]){
    const p=r[name];if(!p||Object.keys(p).length!==DS_METRICS.length||DS_METRICS.some(k=>!Object.prototype.hasOwnProperty.call(p,k)))throw Error("metric allowlist mismatch");
    if(Object.values(p).some(v=>v!==null&&(!Number.isSafeInteger(v)||v<0)))throw Error("bad metric value");
  }
  const ev=new Set(["calendar_event_id","calendar_etag","calendar_updated","calendar_digest","master_sha256","variant_digest","correction","event_ids","event_id","training_events","duty_components"]);
  if(!r.evidence||Object.keys(r.evidence).some(k=>!ev.has(k)))throw Error("unexpected evidence field");
  if(r.evidence.correction&&Object.keys(r.evidence.correction).some(k=>!["source_sha256","source_valid_date","scope"].includes(k)))throw Error("unexpected correction field");
  if(r.duty_numbers&&(!Array.isArray(r.duty_numbers)||r.duty_numbers.some(n=>typeof n!=="string"||!/^\d{7}$/.test(n))||new Set(r.duty_numbers).size!==r.duty_numbers.length))throw Error("invalid duty numbers");
  if(r.evidence.training_events&&(!Array.isArray(r.evidence.training_events)||r.evidence.training_events.some(t=>Object.keys(t).some(k=>!["calendar_event_id","calendar_digest","duration_minutes"].includes(k))||!Number.isSafeInteger(t.duration_minutes)||t.duration_minutes<=0)))throw Error("invalid training evidence");
  if(r.evidence.duty_components&&(!Array.isArray(r.evidence.duty_components)||r.evidence.duty_components.some(t=>Object.keys(t).some(k=>!["duty_number","variant","evidence"].includes(k))||!t.evidence||Object.keys(t.evidence).some(k=>!ev.has(k)||k==="duty_components"||k==="training_events"))))throw Error("invalid component evidence");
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
  return {start,end,calendar_days:dates.length,day_counts:counts,changed_dates:changed,missing_dates:missing,metrics,issues,actual_status:"not_observed",note:"workday counts include explicitly identified training; numeric totals cover planned driving duties only, not unverified training pay; multiple driving duties sum non-overlapping duty durations; unknown/conflict/missing days are not zero"};
}
