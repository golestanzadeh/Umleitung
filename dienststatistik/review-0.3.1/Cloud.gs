/* Native Apps Script collector. Read-only Calendar; Drive reads + creation only.
   Trigger installation is a separate, owner-approved operation. */
function dsEnv(){
  return {
    hash:s=>dsBytesHash(Utilities.newBlob(s,"application/json").getBytes()),
    local:s=>{if(typeof s!=="string"||!/(Z|[+-]\d\d:\d\d)$/.test(s)||!Number.isFinite(Date.parse(s)))throw Error("bad timestamp");return Utilities.formatDate(new Date(s),"Europe/Berlin","yyyy-MM-dd'T'HH:mm:ssXXX");}
  };
}
function dsBytesHash(bytes){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,bytes).map(n=>((n+256)%256).toString(16).padStart(2,"0")).join("");}
function prepareDienststatistikConfig(calendarId,masterId,parentId){
  // Optional owner-run provisioning, no operational trigger and no calendar write.
  const p=PropertiesService.getScriptProperties();if(p.getProperty("DS_CONFIG"))throw Error("config already exists");
  const ownerFolder=Drive.Files.get(parentId,{fields:"id,mimeType,shared,trashed"});
  if(ownerFolder.shared!==false||ownerFolder.trashed||ownerFolder.mimeType!=="application/vnd.google-apps.folder")throw Error("parent not private");
  const sub=Drive.Files.create({name:"Archive",mimeType:"application/vnd.google-apps.folder",parents:[parentId]},null,{fields:"id,parents,shared"});
  if(sub.shared!==false||!sub.parents?.includes(parentId))throw Error("archive folder verification failed");
  const c={calendarId,masterId,archiveFolderId:sub.id};p.setProperty("DS_CONFIG",JSON.stringify(c));return sub.id;
}
function dsConfig(){
  const p=PropertiesService.getScriptProperties(),s=p.getProperty("DS_CONFIG");
  if(!s)throw Error("DS_CONFIG not configured");
  const c=JSON.parse(s);
  for(const key of ["calendarId","masterId","archiveFolderId"])if(typeof c[key]!=="string"||!c[key])throw Error("missing config");
  if(c.masterId===c.archiveFolderId)throw Error("configuration collision");
  return c;
}
function dsReadFile(id){const f=DriveApp.getFileById(id),blob=f.getBlob();return {text:blob.getDataAsString("UTF-8"),sha:dsBytesHash(blob.getBytes())};}
function dsFetchCalendar(c,start,end){
  const calendar=Calendar.Calendars.get(c.calendarId);if(calendar.summary!=="DB"||calendar.timeZone!=="Europe/Berlin")throw Error("calendar identity mismatch");
  // Time bounds are UTC-enlarged; pure engine filters by actual local dates.
  const base={timeMin:dsAddDay(start,-1)+"T00:00:00Z",timeMax:dsAddDay(end,2)+"T00:00:00Z",singleEvents:true,showDeleted:false,maxResults:2500};
  const all=[];let token=null,seen=new Set();
  do{
    const page=Calendar.Events.list(c.calendarId,{...base,...(token?{pageToken:token}:{})});
    if(!Array.isArray(page.items)&&page.items!=null)throw Error("invalid calendar page");
    for(const ev of page.items||[]){
      if(ev.status!=="confirmed")continue;
      if(seen.has(ev.id))throw Error("duplicate calendar ID");seen.add(ev.id);
      if(!ev.start||!ev.end||!ev.id||typeof ev.summary!=="string")throw Error("invalid calendar event");
      const allDay=!!ev.start.date;
      all.push({id:ev.id,summary:ev.summary,status:ev.status,start:allDay?null:ev.start.dateTime,end:allDay?null:ev.end.dateTime,start_date:ev.start.date??null,end_date:ev.end.date??null,description:ev.description??"",etag:ev.etag??null,updated:ev.updated??null,end_time_unspecified:ev.endTimeUnspecified??false});
    }
    token=page.nextPageToken||null;
  }while(token);
  return all;
}
function dsListArchive(c,env){
  const folder=Drive.Files.get(c.archiveFolderId,{fields:"id,mimeType,shared,trashed"});
  if(folder.mimeType!=="application/vnd.google-apps.folder"||folder.shared!==false||folder.trashed)throw Error("archive folder not private");
  let entries=[],names=new Set(),token=null;
  do{
    const rec=Drive.Files.list({q:"'"+c.archiveFolderId+"' in parents and trashed = false",fields:"nextPageToken,files(id,name,mimeType,shared,sha256Checksum,size)",pageSize:1000,...(token?{pageToken:token}:{})});
    for(let f of rec.files||[]){
      if(!/^snapshot-[0-9a-f]{64}\.json$/.test(f.name))continue;
      if(f.shared!==false||f.mimeType!=="application/json")throw Error("unexpected snapshot visibility/type");
      if(names.has(f.name))throw Error("duplicate archive snapshot name");names.add(f.name);
      if(f.sha256Checksum&&f.name!=="snapshot-"+f.sha256Checksum+".json")throw Error("snapshot metadata checksum mismatch");
      entries.push(f);
    }
    token=rec.nextPageToken||null;
  }while(token);
  const props=PropertiesService.getScriptProperties(),indexDigest=dsHash(entries.map(f=>[f.id,f.name,f.sha256Checksum??null]).sort((a,b)=>a[0].localeCompare(b[0])),env);
  function open(f){const raw=dsReadFile(f.id);if(f.sha256Checksum&&f.sha256Checksum!==raw.sha)throw Error("Drive checksum mismatch");const l=JSON.parse(raw.text);if(f.name!=="snapshot-"+dsHash(l,env)+".json"||raw.sha!==env.hash(dsCanonical(l)))throw Error("snapshot digest mismatch");dsValidate(l,env);return l;}
  // Use only when Drive provides checksums for every immutable file and the validated
  // index is unchanged. Any missing checksum, new file, removed file, or fork => full replay.
  const cached=JSON.parse(props.getProperty("DS_HEAD_CACHE")||"null");
  if(cached?.indexDigest===indexDigest&&entries.length&&entries.every(f=>f.sha256Checksum)){
    const f=entries.find(x=>x.id===cached.headId);if(!f)throw Error("head missing");
    return {head:open(f),names};
  }
  const head=dsHead(entries.map(open),env);
  if(entries.length){const f=entries.find(x=>x.name==="snapshot-"+dsHash(head,env)+".json");props.setProperty("DS_HEAD_CACHE",JSON.stringify({indexDigest,headId:f.id}));}
  else props.deleteProperty("DS_HEAD_CACHE");
  return {head,names};
}
function dsWriteArchive(c,ledger,env){
  const body=dsCanonical(ledger),name="snapshot-"+dsHash(ledger,env)+".json",blob=Utilities.newBlob(body,"application/json",name);
  const made=Drive.Files.create({name,mimeType:"application/json",parents:[c.archiveFolderId]},blob,{fields:"id,name,parents,shared,sha256Checksum"});
  if(made.shared!==false||!made.parents?.includes(c.archiveFolderId))throw Error("snapshot permission or parent mismatch");
  const readback=dsReadFile(made.id);
  if(readback.sha!==env.hash(body)||readback.text!==body)throw Error("snapshot readback mismatch");
  return made.id;
}
function dsCapture(reviewOnly){
  if(reviewOnly!==true)dsApprovedSchedule();
  const lock=LockService.getScriptLock();if(!lock.tryLock(10000))throw Error("capture already running");
  const props=PropertiesService.getScriptProperties();
  try{
    const c=dsConfig(),env=dsEnv(),now=new Date(),today=env.local(now.toISOString()).slice(0,10);
    if(!reviewOnly&&today<DS_START){console.log("NOT_STARTED");return {mode:"not_started",recordCount:0,changed:false};}
    // Only the current Berlin calendar date is committed. A pre-start review may
    // preview the first scheduled date, but cannot create or change an archive.
    const start=reviewOnly&&today<DS_START?DS_START:today,end=start;
    const old=dsListArchive(c,env);
    const master=dsReadFile(c.masterId),events=dsFetchCalendar(c,start,end);
    const records=dsBuild(events,JSON.parse(master.text),master.sha,start,end,env);
    const absent=Object.prototype.hasOwnProperty.call(records,start)?[]:[start];
    // An empty successful calendar query is not a day off or zero work. Preserve
    // a previous same-day record, otherwise record explicit unknown values.
    if(absent.length&&!old.head.days?.[start]){
      records[start]={date:start,weekday:dsWeek(start),kind:"unknown",quality:"unresolved",planned:dsNull(),actual:dsNull(),actual_status:"not_observed",issues:["NO_CALENDAR_EVENT"],evidence:{}};
    }
    const next=dsMerge(old.head,records,now.toISOString(),env),changed=dsCanonical(next)!==dsCanonical(old.head);
    const anomalies=Object.entries(records).filter(([d,r])=>r.issues.length>0).map(([date,r])=>({date,issues:r.issues}));
    let snapshotId=null;
    if(!reviewOnly&&changed){
      // Single script lock serializes all native triggers. Recheck before writing.
      const reread=dsListArchive(c,env);if(dsCanonical(reread.head)!==dsCanonical(old.head))throw Error("archive changed before write");
      snapshotId=dsWriteArchive(c,next,env);
      const after=dsListArchive(c,env);if(dsHash(after.head,env)!==dsHash(next,env))throw Error("archive post-write verification failed");
    }
    const receipt={mode:reviewOnly?"review":"active",at:now.toISOString(),recordCount:Object.keys(records).length,changed,snapshotId,absentFuture:absent.slice(0,20),absentCount:absent.length,anomalies:anomalies.slice(0,20),anomalyCount:anomalies.length,head:dsHash(next,env)};
    // Durable heartbeat reveals stale runs even if source values unchanged. No operational details in logs.
    props.setProperty(reviewOnly?"DS_LAST_REVIEW":"DS_LAST_OK",JSON.stringify(receipt));props.deleteProperty("DS_LAST_ERROR");console.log(JSON.stringify({mode:receipt.mode,recordCount:receipt.recordCount,changed:receipt.changed,anomalies:anomalies.length,absent:absent.length}));
    return reviewOnly?{...receipt,preview:dsReport(next,start,end,env)}:receipt;
  }catch(err){props.setProperty("DS_LAST_ERROR",JSON.stringify({at:new Date().toISOString(),message:String(err.message||err).slice(0,500)}));throw err;}
  finally{lock.releaseLock();}
}
function reviewDienststatistik(){return dsCapture(true);}
function captureDienststatistik(){dsApprovedSchedule();return dsCapture(false);}
function reportDienststatistik(start,end){const c=dsConfig(),env=dsEnv();return dsReport(dsListArchive(c,env).head,start,end,env);}
function inspectDienststatistik(){const p=PropertiesService.getScriptProperties();return {lastReview:p.getProperty("DS_LAST_REVIEW"),lastOK:p.getProperty("DS_LAST_OK"),lastError:p.getProperty("DS_LAST_ERROR"),triggers:ScriptApp.getProjectTriggers().map(t=>({handler:t.getHandlerFunction(),event:String(t.getEventType())}))};}
function dsApprovedSchedule(){
  const props=PropertiesService.getScriptProperties();
  const schedule=JSON.parse(props.getProperty("DS_APPROVED_DAILY_SCHEDULE")||"null");
  if(!schedule||schedule.ownerApproved!==true||!Number.isInteger(schedule.hourBerlin)||schedule.hourBerlin<0||schedule.hourBerlin>23)throw Error("daily schedule not owner-approved");
  return schedule;
}
function activateDienststatistik(){
  // Live project is not updated by this review. A human must inspect the legacy
  // calendar cleanup and explicitly approve the schedule before setting this property.
  const c=dsConfig(),schedule=dsApprovedSchedule();
  const handlers=new Set(["captureDienststatistik","calendarDienststatistik"]);
  if(ScriptApp.getProjectTriggers().some(t=>handlers.has(t.getHandlerFunction())))throw Error("already configured; inspect first");
  // Capture the current day only (no write before DS_START), then install one daily trigger.
  const receipt=captureDienststatistik();
  const t=ScriptApp.newTrigger("captureDienststatistik").timeBased().inTimezone("Europe/Berlin").atHour(schedule.hourBerlin).everyDays(1).create();
  return {receipt,triggers:[t.getUniqueId()]};
}
function pauseDienststatistik(){for(const t of ScriptApp.getProjectTriggers())if(["captureDienststatistik","calendarDienststatistik"].includes(t.getHandlerFunction()))ScriptApp.deleteTrigger(t);}
