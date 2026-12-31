/* Completely isolated mock: no live services, credentials or user data. */
const fs=require("fs"),vm=require("vm"),crypto=require("crypto"),assert=require("node:assert/strict");
const D="2027-01-03",T="1234567",K="test";
const m={metadata:{status:"PRODUCTION_AUTHORIZED"},calendar_index:{[D]:{[T]:K}},duties:{[K]:{duty_id:T,start:"08:00",end:"09:00",end_day_offset:0,valid_dates:[D],operational_status:"SOURCE_GEOMETRY_LABEL_CONTINUITY_PASS",description:"plan",official:{km:"12.345",paid:"0.55",driving:"0.40",pause:"0.05",shift:"1.00"},activities:[{kind:"stationary",start:"08:00",end:"08:10",minutes:10},{kind:"trip",start:"08:10",end:"08:50"},{kind:"non_revenue",start:"08:50",end:"09:00"}]}}};
let events=[{id:"sample",summary:T,status:"confirmed",description:"plan",start:{dateTime:D+"T08:00:00+01:00"},end:{dateTime:D+"T09:00:00+01:00"}}],files=new Map(),props=new Map(),triggers=[],writes=0,failCalendar=false,failWrite=false,failTrigger=false,locks=0;
const hash=x=>crypto.createHash("sha256").update(x).digest("hex"),meta=(id,name,body,parent)=>({id,name,body,parents:[parent],shared:false,mimeType:"application/json",sha256Checksum:hash(body)});
files.set("archive",{id:"archive",name:"Archive",mimeType:"application/vnd.google-apps.folder",shared:false,trashed:false});files.set("master",meta("master","master",JSON.stringify(m),"source"));
props.set("DS_CONFIG",JSON.stringify({calendarId:"cal",masterId:"master",geoId:"unused-legacy-value",archiveFolderId:"archive"}));
function local(date){const p=Object.fromEntries(new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"longOffset"}).formatToParts(date).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second+p.timeZoneName.replace("GMT","");}
const blob=body=>({body,getBytes:()=>Buffer.from(body),getDataAsString:()=>body});
class FrozenDate extends Date {constructor(...a){super(...(a.length?a:["2026-12-31T12:00:00Z"]));}}
const services={
 Utilities:{newBlob:blob,DigestAlgorithm:{SHA_256:"sha256"},computeDigest:(alg,b)=>[...crypto.createHash(alg).update(b).digest()],formatDate:local},
 PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)??null,setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k)})},
 DriveApp:{getFileById:id=>({getBlob:()=>{if(!files.has(id))throw Error("missing "+id);return blob(files.get(id).body)}})},
 Drive:{Files:{get:id=>{if(!files.has(id))throw Error("missing");return files.get(id)},list:()=>({files:[...files.values()].filter(f=>f.parents?.includes("archive"))}),create:(m,b)=>{if(failWrite)throw Error("simulated upload failure");assert.deepEqual([...m.parents],["archive"]);writes++;let id="file"+writes,f=meta(id,m.name,b.body,"archive");files.set(id,f);return f;}}},
 Calendar:{Calendars:{get:id=>{assert.equal(id,"cal");return {summary:"DB",timeZone:"Europe/Berlin"}}},Events:{list:(id,params)=>{if(failCalendar)throw Error("simulated Calendar failure");assert.equal(id,"cal");return params.pageToken?{items:events}:{items:[],nextPageToken:"second"}}}},
 LockService:{getScriptLock:()=>({tryLock:()=>{locks++;return true},releaseLock:()=>locks--})},
 ScriptApp:{getProjectTriggers:()=>triggers,newTrigger:handler=>{const b={timeBased:()=>b,inTimezone:z=>{assert.equal(z,"Europe/Berlin");return b},atHour:h=>{assert.equal(h,2);return b},everyDays:n=>{assert.equal(n,1);return b},create:()=>{if(failTrigger)throw Error("simulated trigger failure");const t={getUniqueId:()=>"daily",getHandlerFunction:()=>handler,getEventType:()=>"CLOCK"};triggers.push(t);return t}};return b},deleteTrigger:t=>{triggers=triggers.filter(x=>x!==t)}}
};
const ctx=vm.createContext({...services,console,Date:FrozenDate,JSON,Number,Math,Set,Map,Error,Object,Array,String,RegExp});
vm.runInContext(fs.readFileSync(__dirname+"/Engine.gs","utf8"),ctx);vm.runInContext(fs.readFileSync(__dirname+"/Cloud.gs","utf8"),ctx);
let n=0;function test(label,fn){fn();n++;console.log("PASS",label);}
test("review: only mock reads, no uploads or triggers",()=>{const r=ctx.reviewDienststatistik();assert.equal(r.recordCount,1);assert.equal(writes,0);assert.equal(triggers.length,0);assert.equal(locks,0);});
test("no active capture or trigger without separately approved schedule",()=>{assert.throws(()=>ctx.captureDienststatistik());assert.throws(()=>ctx.activateDienststatistik());assert.equal(writes,0);assert.equal(triggers.length,0);});
test("invalid schedule rejected",()=>{props.set("DS_APPROVED_DAILY_SCHEDULE",JSON.stringify({ownerApproved:true,hourBerlin:24}));assert.throws(()=>ctx.activateDienststatistik());assert.equal(writes,0);});
test("mock approved bootstrap creates one daily trigger only",()=>{props.set("DS_APPROVED_DAILY_SCHEDULE",JSON.stringify({ownerApproved:true,hourBerlin:2}));const r=ctx.activateDienststatistik();assert.equal(writes,1);assert.equal(r.receipt.recordCount,1);assert.equal(triggers.length,1);});
test("unchanged capture: no duplicates",()=>{const r=ctx.captureDienststatistik();assert.equal(r.changed,false);assert.equal(writes,1);});
test("report only allowlisted metrics",()=>{const r=ctx.reportDienststatistik(D,D);assert.equal(r.metrics.total_meters.known_sum,12345);assert.equal(r.metrics.trip_count,undefined);assert.equal(r.metrics.deadhead_meters,undefined);assert.equal(r.line_days,undefined);});
test("source failure retains archive",()=>{failCalendar=true;assert.throws(()=>ctx.captureDienststatistik());failCalendar=false;assert.equal(writes,1);assert(props.has("DS_LAST_ERROR"));});
test("cleanup absence retains archived history",()=>{const saved=events;events=[];const r=ctx.captureDienststatistik();events=saved;assert.equal(r.changed,false);assert.equal(writes,1);});
test("changed record and write failure leave predecessor",()=>{events[0].description+=" changed";failWrite=true;assert.throws(()=>ctx.captureDienststatistik());failWrite=false;assert.equal(writes,1);});
test("successful revision adds immutable successor",()=>{const r=ctx.captureDienststatistik();assert.equal(r.changed,true);assert.equal(writes,2);assert.equal(ctx.reportDienststatistik(D,D).changed_dates.length,1);});
test("duplicate activation blocked",()=>assert.throws(()=>ctx.activateDienststatistik()));
test("pause only own native triggers",()=>{ctx.pauseDienststatistik();assert.equal(triggers.length,0);assert.equal(writes,2);});
test("trigger creation failure leaves no trigger",()=>{failTrigger=true;assert.throws(()=>ctx.activateDienststatistik());failTrigger=false;assert.equal(triggers.length,0);assert.equal(writes,2);});
test("no lock leaked after failures",()=>assert.equal(locks,0));
console.log("Cloud-boundary mock tests passed:",n);
