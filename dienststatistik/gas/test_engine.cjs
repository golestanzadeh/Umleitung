const fs=require("fs"),vm=require("vm"),crypto=require("crypto"),assert=require("node:assert/strict");
const ctx=vm.createContext({console,Date,JSON,Number,Math,Set,Map,Error,Object,Array,String,RegExp});
vm.runInContext(fs.readFileSync(__dirname+"/Engine.gs","utf8"),ctx);
const hash=s=>crypto.createHash("sha256").update(s).digest("hex");
function local(s){
 const parts=Object.fromEntries(new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"longOffset"}).formatToParts(new Date(s)).map(p=>[p.type,p.value]));
 return parts.year+"-"+parts.month+"-"+parts.day+"T"+parts.hour+":"+parts.minute+":"+parts.second+parts.timeZoneName.replace("GMT","");
}
const env={hash,local},clone=x=>JSON.parse(JSON.stringify(x));
const D="2027-01-03",T="1234567",K="test",NOW="2026-12-31T12:00:00Z";
const e={id:"synthetic",summary:T,start:D+"T08:00:00+01:00",end:D+"T09:00:00+01:00",description:"plan",status:"confirmed"};
const d={duty_id:T,start:"08:00",end:"09:00",end_day_offset:0,valid_dates:[D],operational_status:"SOURCE_GEOMETRY_LABEL_CONTINUITY_PASS",description:"plan",official:{km:"12.345",paid:"0.55",driving:"0.40",pause:"0.05",shift:"1.00"},activities:[{kind:"stationary",start:"08:00",end:"08:10",minutes:10},{kind:"trip",start:"08:10",end:"08:50",raw_code:"L123*",origin:"A",destination:"B"},{kind:"non_revenue",start:"08:50",end:"09:00"}]};
const m={metadata:{status:"PRODUCTION_AUTHORIZED"},calendar_index:{[D]:{[T]:K}},duties:{[K]:d}},g={variants:{[K]:{direct_selection:"unique",direct_pdf:{trips:[{trip_id:"1111123",line:"1111",origin:"A",destination:"B",stops:[{time:"08:10"},{time:"08:50"}]}]}}}};
let passes=0;
function test(label,fn){fn();passes++;console.log("PASS",label);}
const build=(events=[e],master=m,geo=g)=>ctx.dsBuild(events,master,"master",geo,"geo",D,"2027-01-10",env);
const base=build(),ledger=ctx.dsMerge({},base,NOW,env);
test("exact plan, integer values",()=>{assert.equal(base[D].quality,"matched_plan");assert.equal(base[D].planned.total_meters,12345);assert.equal(base[D].planned.paid_minutes,55);assert.equal(base[D].planned.stationary_minutes,10);assert.equal(base[D].lines[0],"1111");});
test("unknown fields preserved",()=>{assert.equal(base[D].planned.deadhead_meters,null);assert(Object.values(base[D].actual).every(x=>x===null));});
test("minutes H.MM",()=>assert.equal(ctx.dsHM("7.48"),468));
test("invalid H.MM",()=>assert.throws(()=>ctx.dsHM("7.60")));
test("override marker",()=>assert.equal(build([{...e,description:"plan\nDienstplan-Calendar DAILY_OVERRIDE"}])[D].quality,"matched_plan"));
test("mismatch yields null km",()=>assert.equal(build([{...e,description:"other"}])[D].planned.total_meters,null));
test("unknown date-index",()=>assert.equal(build([e],{...m,calendar_index:{}})[D].quality,"unresolved"));
test("duplicate events conflict",()=>assert.equal(build([e,{...e,id:"two"}])[D].kind,"conflict"));
test("ambiguous line not assumed",()=>{let x=clone(g);x.variants[K].direct_pdf.trips.push({...x.variants[K].direct_pdf.trips[0],trip_id:"2222123"});assert.equal(build([e],m,x)[D].lines_complete,false)});
test("identical replay",()=>assert.equal(ctx.dsCanonical(ctx.dsMerge(ledger,base,NOW,env)),ctx.dsCanonical(ledger)));
test("cleanup absence retains prior",()=>assert.equal(ctx.dsCanonical(ctx.dsMerge(ledger,build([]),NOW,env)),ctx.dsCanonical(ledger)));
const newer=ctx.dsMerge(ledger,build([{...e,description:"changed"}]),NOW,env);
test("history retained",()=>{assert.equal(newer.days[D].length,2);assert.equal(ctx.dsCanonical(newer.days[D][0]),ctx.dsCanonical(ledger.days[D][0]));});
test("archive head",()=>assert.equal(ctx.dsHash(ctx.dsHead([newer,ledger],env),env),ctx.dsHash(newer,env)));
test("archive missing parent",()=>assert.throws(()=>ctx.dsHead([newer],env)));
test("archive fork",()=>assert.throws(()=>ctx.dsHead([newer,ledger,ctx.dsMerge(ledger,build([{...e,description:"different"}]),NOW,env)],env)));
test("corruption rejected",()=>{let a=clone(ledger);a.days[D][0].record.planned.total_meters=1;assert.throws(()=>ctx.dsValidate(a,env));});
test("missing dates not zero",()=>{let r=ctx.dsReport(ledger,D,"2027-01-04",env);assert.equal(r.day_counts.missing,1);assert.equal(r.metrics.total_meters.complete_total,null);});
test("explicit free",()=>assert.equal(build([{...e,summary:"Ruhe",start_date:D,end_date:"2027-01-04"}])[D].kind,"free"));
test("explicit sickness",()=>assert.equal(build([{...e,summary:"Krank",start_date:D,end_date:"2027-01-04"}])[D].kind,"sick"));
test("multi-day leave",()=>assert.equal(Object.keys(build([{...e,summary:"Urlaub",start_date:D,end_date:"2027-01-06"}])).length,3));
test("cancelled ignored",()=>assert.equal(Object.keys(build([{...e,status:"cancelled"}])).length,0));
test("source failure closed",()=>assert.throws(()=>build([e],{...m,metadata:{status:"bad"}})));
test("bad timeline",()=>{let x=clone(m);x.duties[K].activities[1].start="08:12";assert.equal(build([e],x)[D].issues[0],"SOURCE_VALIDATION_FAILED");});
test("provisional correction",()=>{let x=clone(m);x.duties[K].source_correction={owner_authorized:true};x.duties[K].official.paid=null;assert.equal(build([e],x)[D].quality,"provisional_corrected_plan");assert.equal(build([e],x)[D].planned.paid_minutes,null);});
test("overnight",()=>{let x=clone(m);Object.assign(x.duties[K],{start:"23:30",end:"00:30",end_day_offset:1,activities:[{kind:"trip",start:"23:30",end:"00:30"}]});assert.equal(build([{...e,start:D+"T23:30:00+01:00",end:"2027-01-04T00:30:00+01:00"}],x)[D].planned.movement_minutes,60);});
if(process.argv[2]){
 const dir=process.argv[2],read=n=>fs.readFileSync(dir+"/"+n,"utf8");
 const rawM=read("Dienstplan.json"),rawG=read("geo.json"),events=JSON.parse(read("calendar.json")),expected=JSON.parse(read("preview-report.json"));
 const actual=ctx.dsReport(ctx.dsMerge({},ctx.dsBuild(events,JSON.parse(rawM),hash(rawM),JSON.parse(rawG),hash(rawG),"2027-01-01","2027-01-31",env),NOW,env),"2027-01-01","2027-01-31",env);
 test("real January: complete JS/Python report equality",()=>assert.equal(ctx.dsCanonical(actual),ctx.dsCanonical(expected)));
}
console.log("Total passed:",passes);
