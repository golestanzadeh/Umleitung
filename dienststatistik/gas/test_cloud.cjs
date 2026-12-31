/* Local mock of Google service boundary. No live credentials or service traffic. */
const fs=require("fs"),vm=require("vm"),crypto=require("crypto"),assert=require("node:assert/strict");
const dir=process.argv[2];if(!dir)throw Error("pass private fixture directory");
const rawM=fs.readFileSync(dir+"/Dienstplan.json","utf8"),rawG=fs.readFileSync(dir+"/geo.json","utf8"),cal=JSON.parse(fs.readFileSync(dir+"/calendar.json","utf8"));
let events=cal.map(e=>({id:e.id,summary:e.summary,status:e.status,start:e.start_date?{date:e.start_date}:{dateTime:e.start},end:e.end_date?{date:e.end_date}:{dateTime:e.end},description:e.description,etag:e.etag,updated:e.updated})),files=new Map(),props=new Map(),triggers=[],writes=0,failCalendar=false,failWrite=false,failTrigger=false,locks=0;
const hash=x=>crypto.createHash("sha256").update(x).digest("hex"),meta=(id,name,body,parent)=>({id,name,body,parents:[parent],shared:false,mimeType:"application/json",sha256Checksum:hash(body)});
const folder={id:"archive",name:"Archive",mimeType:"application/vnd.google-apps.folder",shared:false,trashed:false};
files.set("archive",folder);files.set("master",meta("master","master",rawM,"source"));files.set("geo",meta("geo","geo",rawG,"source"));
props.set("DS_CONFIG",JSON.stringify({calendarId:"cal",masterId:"master",geoId:"geo",archiveFolderId:"archive"}));
function local(date){const p=Object.fromEntries(new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"longOffset"}).formatToParts(date).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second+p.timeZoneName.replace("GMT","");}
const blob=body=>({body,getBytes:()=>Buffer.from(body),getDataAsString:()=>body});
class FrozenDate extends Date {constructor(...a){super(...(a.length?a:["2026-12-31T12:00:00Z"]));}}
const services={
 Utilities:{newBlob:blob,DigestAlgorithm:{SHA_256:"sha256"},computeDigest:(alg,b)=>[...crypto.createHash(alg).update(b).digest()],formatDate:local},
 PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)??null,setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k)})},
 DriveApp:{getFileById:id=>({getBlob:()=>{if(!files.has(id))throw Error("missing");return blob(files.get(id).body)}})},
 Drive:{Files:{get:id=>{if(!files.has(id))throw Error("missing");return files.get(id)},list:()=>({files:[...files.values()].filter(f=>f.parents?.includes("archive"))}),create:(m,b)=>{if(failWrite)throw Error("simulated upload failure");assert.deepEqual([...m.parents],["archive"]);writes++;let id="file"+writes,f=meta(id,m.name,b.body,"archive");files.set(id,f);return f;}}},
 Calendar:{Calendars:{get:id=>{assert.equal(id,"cal");return {summary:"DB",timeZone:"Europe/Berlin"}}},Events:{list:(id,params)=>{if(failCalendar)throw Error("simulated Calendar failure");assert.equal(id,"cal");return params.pageToken?{items:events.slice(15)}:{items:events.slice(0,15),nextPageToken:"second"}}}},
 LockService:{getScriptLock:()=>({tryLock:()=>{locks++;return true},releaseLock:()=>locks--})},
 ScriptApp:{getProjectTriggers:()=>triggers,newTrigger:handler=>{let type="";const b={timeBased:()=>{type="timer";return b},everyMinutes:n=>{assert.equal(n,10);return b},forUserCalendar:id=>{assert.equal(id,"cal");type="calendar";return b},onEventUpdated:()=>b,create:()=>{if(failTrigger&&type==="calendar")throw Error("simulated trigger failure");const t={getUniqueId:()=>type,getHandlerFunction:()=>handler,getEventType:()=>type};triggers.push(t);return t}};return b},deleteTrigger:t=>{triggers=triggers.filter(x=>x!==t)}}
};
const ctx=vm.createContext({...services,console,Date:FrozenDate,JSON,Number,Math,Set,Map,Error,Object,Array,String,RegExp});
vm.runInContext(fs.readFileSync(__dirname+"/Engine.gs","utf8"),ctx);vm.runInContext(fs.readFileSync(__dirname+"/Cloud.gs","utf8"),ctx);
let n=0;function test(label,fn){fn();n++;console.log("PASS",label);}
test("review queries paginated real fixture; no upload or triggers",()=>{const r=ctx.reviewDienststatistik();assert.equal(r.recordCount,31);assert.equal(writes,0);assert.equal(triggers.length,0);assert.equal(locks,0);});
test("bootstrap exactly one archive then create two triggers",()=>{const r=ctx.activateDienststatistik();assert.equal(writes,1);assert.equal(r.receipt.recordCount,31);assert.equal(triggers.length,2);});
test("native periodic run unchanged: no duplicates",()=>{const r=ctx.captureDienststatistik();assert.equal(r.changed,false);assert.equal(writes,1);});
test("report same totals; independent native-format adapter",()=>{const r=ctx.reportDienststatistik("2027-01-01","2027-01-31"),expected=JSON.parse(fs.readFileSync(dir+"/preview-report.json","utf8"));assert.equal(ctx.dsCanonical(r),ctx.dsCanonical(expected));});
test("source failure retains archive",()=>{failCalendar=true;assert.throws(()=>ctx.captureDienststatistik());failCalendar=false;assert.equal(writes,1);assert(props.has("DS_LAST_ERROR"));});
test("cleanup absence retains archived history",()=>{events=events.filter(e=>e.summary!=="Ruhe");const r=ctx.captureDienststatistik();assert.equal(r.changed,false);assert.equal(writes,1);});
test("changed record and write failure leave predecessor",()=>{let x=events.find(e=>/^\d{7}$/.test(e.summary));x.description+=" changed";failWrite=true;assert.throws(()=>ctx.captureDienststatistik());failWrite=false;assert.equal(writes,1);});
test("successful revision adds immutable successor",()=>{const r=ctx.captureDienststatistik();assert.equal(r.changed,true);assert.equal(writes,2);assert.equal(ctx.reportDienststatistik("2027-01-01","2027-01-31").changed_dates.length,1);});
test("duplicate activation blocked",()=>assert.throws(()=>ctx.activateDienststatistik()));
test("pause only own native triggers",()=>{ctx.pauseDienststatistik();assert.equal(triggers.length,0);assert.equal(writes,2);});
test("partly failed trigger install rolls back created triggers",()=>{failTrigger=true;assert.throws(()=>ctx.activateDienststatistik());failTrigger=false;assert.equal(triggers.length,0);assert.equal(writes,2);});
test("no lock leaked after failures",()=>assert.equal(locks,0));
console.log("Cloud-boundary mock tests passed:",n);
