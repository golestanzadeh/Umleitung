// PUBLIC REFERENCE TEMPLATE ONLY. Private identifiers removed; do not deploy without owner configuration and review.
/** DB cleanup v1.0 — daily planner + one targeted, one-time trigger.
 * Existing deletePastEvents and clearSpecificCalendar remain untouched.
 * No Calendar mutation during preview, installation or daily planning.
 */
const CC_CALENDAR_ID = 'REPLACE_WITH_OWNER_DB_CALENDAR_ID';
const CC_TZ = 'Europe/Berlin';
const CC_GRACE_MS = 5 * 60 * 1000;
const CC_MIN_DELAY_MS = 60 * 1000;
const CC_DAILY_HOUR = 2;
const CC_ENABLED = 'CC_V1_ENABLED';
const CC_NEXT = 'CC_V1_NEXT';
const CC_DAILY = 'planCalendarCleanup';
const CC_WORKER = 'deleteScheduledCalendarEvent';

function ccWithLock_(fn) {
  const lock=LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw Error('Cleanup lock busy');
  try { return fn(); } finally { lock.releaseLock(); }
}
function ccProps_() { return PropertiesService.getScriptProperties(); }
function ccTriggers_(handler) {
  return ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===handler);
}
function ccVerifyCalendar_() {
  const cal=Calendar.Calendars.get(CC_CALENDAR_ID);
  if (cal.summary!==CALENDAR_NAME || cal.summary!=='DB' || cal.timeZone!==CC_TZ)
    throw Error('DB calendar identity or timezone mismatch');
}
function ccEndMs_(event) {
  if (!event || event.status==='cancelled' || event.endTimeUnspecified || !event.end) return null;
  let time;
  if (event.end.dateTime && /(?:Z|[+-]\d\d:\d\d)$/.test(event.end.dateTime)) {
    time=Date.parse(event.end.dateTime);
  } else if (event.end.date && /^\d{4}-\d{2}-\d{2}$/.test(event.end.date)) {
    // All-day end date is exclusive; use midnight in DB calendar's timezone.
    time=Utilities.parseDate(event.end.date+' 00:00',CC_TZ,'yyyy-MM-dd HH:mm').getTime();
  } else return null;
  return Number.isFinite(time)?time:null;
}
function ccChoose_(events) {
  const eligible=[];
  for (const event of events) {
    const end=ccEndMs_(event);
    if (end!==null && typeof event.id==='string' && event.id && event.etag)
      eligible.push({eventId:event.id,endMs:end,dueMs:end+CC_GRACE_MS,title:event.summary||''});
  }
  eligible.sort((a,b)=>a.dueMs-b.dueMs || a.eventId.localeCompare(b.eventId));
  return eligible[0]||null;
}
function ccReadNext_(now) {
  ccVerifyCalendar_();
  const start=new Date(now); start.setMonth(start.getMonth()-3);
  const end=new Date(now+7*86400000);
  const query={timeMin:start.toISOString(),timeMax:end.toISOString(),
    singleEvents:true,showDeleted:false,maxResults:2500,
    fields:'nextPageToken,items(id,etag,status,end,endTimeUnspecified,summary)'};
  const items=[]; let token; const seen=new Set();
  do {
    const res=Calendar.Events.list(CC_CALENDAR_ID,Object.assign({},query,token?{pageToken:token}:{}));
    for (const event of res.items||[]) {
      if(seen.has(event.id))throw Error('Duplicate calendar event in paginated response');
      seen.add(event.id); items.push(event);
    }
    token=res.nextPageToken;
  } while(token);
  return ccChoose_(items);
}
function ccState_() {
  return JSON.parse(ccProps_().getProperty(CC_NEXT)||'null');
}
function ccRemoveWorkersExcept_(keepId) {
  for (const t of ccTriggers_(CC_WORKER))
    if (t.getUniqueId()!==keepId) ScriptApp.deleteTrigger(t);
}
function ccPlanLocked_(now) {
  const target=ccReadNext_(now), props=ccProps_(), previous=ccState_();
  if (!target) {
    props.deleteProperty(CC_NEXT);
    ccRemoveWorkersExcept_(null);
    return {next:null};
  }
  const due=Math.max(target.dueMs,now+CC_MIN_DELAY_MS);
  if (previous && previous.eventId===target.eventId && previous.endMs===target.endMs &&
      previous.runAt>now && ccTriggers_(CC_WORKER).some(t=>t.getUniqueId()===previous.triggerId)) {
    ccRemoveWorkersExcept_(previous.triggerId);
    return {next:previous,reused:true};
  }
  // Create the replacement before retiring the previous worker.
  const trigger=ScriptApp.newTrigger(CC_WORKER).timeBased().at(new Date(due)).create();
  const next={eventId:target.eventId,endMs:target.endMs,runAt:due,triggerId:trigger.getUniqueId()};
  try { props.setProperty(CC_NEXT,JSON.stringify(next)); }
  catch(err) { ScriptApp.deleteTrigger(trigger); throw err; }
  ccRemoveWorkersExcept_(next.triggerId);
  Logger.log(JSON.stringify({action:'scheduled',end:new Date(target.endMs).toISOString(),
    runAt:new Date(due).toISOString(),title:target.title}));
  return {next};
}
function previewCalendarCleanup() {
  const next=ccReadNext_(Date.now());
  const output=next?{title:next.title,end:Utilities.formatDate(new Date(next.endMs),CC_TZ,'yyyy-MM-dd HH:mm:ss'),
    planned:Utilities.formatDate(new Date(Math.max(next.dueMs,Date.now()+CC_MIN_DELAY_MS)),CC_TZ,'yyyy-MM-dd HH:mm:ss')}:null;
  Logger.log(JSON.stringify({mode:'PREVIEW_NO_WRITES',next:output}));
  return output;
}
function startCalendarCleanup() {
  // Install new triggers ONLY; the owner retires the legacy trigger after verification.
  return ccWithLock_(()=>{
    const props=ccProps_();
    if(props.getProperty(CC_ENABLED)||ccTriggers_(CC_DAILY).length||ccTriggers_(CC_WORKER).length)
      throw Error('Cleanup v1 is already installed; inspect first');
    ccVerifyCalendar_();
    let daily=null;
    try {
      daily=ScriptApp.newTrigger(CC_DAILY).timeBased().inTimezone(CC_TZ).atHour(CC_DAILY_HOUR).everyDays(1).create();
      const plan=ccPlanLocked_(Date.now());
      props.setProperty(CC_ENABLED,'true');
      Logger.log(JSON.stringify({action:'STARTED',dailyTrigger:daily.getUniqueId(),next:plan.next}));
      return plan;
    } catch (err) {
      props.deleteProperty(CC_ENABLED); props.deleteProperty(CC_NEXT);
      ccRemoveWorkersExcept_(null);
      if(daily)ScriptApp.deleteTrigger(daily);
      throw err;
    }
  });
}
function planCalendarCleanup() {
  return ccWithLock_(()=>{
    if(ccProps_().getProperty(CC_ENABLED)!=='true') return;
    try { return ccPlanLocked_(Date.now()); } finally { ccRefreshReportSafely_(); }
  });
}
function ccIsMissing_(error) {
  return /(?:\b404\b|\b410\b|not found|has been deleted)/i.test(String(error));
}
function ccIsConflict_(error) {
  return /(?:\b412\b|precondition failed|conditionNotMet)/i.test(String(error));
}
function deleteScheduledCalendarEvent(triggerEvent) {
  return ccWithLock_(()=>{
    const props=ccProps_(), next=ccState_();
    // Reject editor/manual invocation and stale or replaced trigger UIDs.
    if (props.getProperty(CC_ENABLED)!=='true' || !next ||
        String(triggerEvent&&triggerEvent.triggerUid)!==String(next.triggerId)) return;
    ccVerifyCalendar_();
    let event=null;
    try { event=Calendar.Events.get(CC_CALENDAR_ID,next.eventId); }
    catch (err) { if(!ccIsMissing_(err))throw err; }
    if (event && event.id!==next.eventId) throw Error('Event identity mismatch');
    const end=ccEndMs_(event);
    if (event && end!==null && Date.now()>=end+CC_GRACE_MS && event.etag) {
      try {
        // If a concurrent edit changes the ETag, Calendar rejects the deletion.
        // singleEvents=True planned an individual occurrence, never a series.
        Calendar.Events.remove(CC_CALENDAR_ID,event.id,{sendUpdates:'none'},{'If-Match':event.etag});
        Logger.log(JSON.stringify({action:'DELETED',title:event.summary||'',end:new Date(end).toISOString(),at:new Date().toISOString()}));
      } catch(err) {
        if(!ccIsMissing_(err)&&!ccIsConflict_(err))throw err;
        Logger.log('Deletion skipped: event removed or changed concurrently');
      }
    } else Logger.log('Deletion skipped: not ended, missing, cancelled or ambiguous');
    // Retire this trigger; calculate next event from fresh source.
    props.deleteProperty(CC_NEXT);
    ccRemoveWorkersExcept_(null);
    try { return ccPlanLocked_(Date.now()); } finally { ccRefreshReportSafely_(); }
  });
}
function inspectCalendarCleanup() {
  const next=ccState_();
  const status={enabled:ccProps_().getProperty(CC_ENABLED)==='true',
    daily:ccTriggers_(CC_DAILY).length,worker:ccTriggers_(CC_WORKER).length,
    legacy:ccTriggers_('deletePastEvents').length,
    next:next?{end:Utilities.formatDate(new Date(next.endMs),CC_TZ,'yyyy-MM-dd HH:mm:ss'),
      runAt:Utilities.formatDate(new Date(next.runAt),CC_TZ,'yyyy-MM-dd HH:mm:ss')}:null};
  Logger.log(JSON.stringify(status)); return status;
}
function stopCalendarCleanup() {
  // Does not affect legacy/report/file-cleanup triggers or events.
  return ccWithLock_(()=>{
    const props=ccProps_(); props.deleteProperty(CC_ENABLED);props.deleteProperty(CC_NEXT);
    ccRemoveWorkersExcept_(null);
    for(const t of ccTriggers_(CC_DAILY))ScriptApp.deleteTrigger(t);
  });
}
