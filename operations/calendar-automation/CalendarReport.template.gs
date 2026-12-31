// PUBLIC REFERENCE TEMPLATE ONLY. Private identifiers removed; do not deploy without owner configuration and review.
function refreshCalendarReportHtml() {
  return ccWithLock_(() => refreshCalendarReportHtmlLocked_());
}

// Same renderer and existing Drive file; never create or change sharing.
function refreshCalendarReportHtmlLocked_() {
  ccVerifyCalendar_();
  const cal = CalendarApp.getCalendarById(CC_CALENDAR_ID);
  if (!cal) throw Error('DB calendar not accessible');
  const tz = Session.getScriptTimeZone();
  if (tz !== CC_TZ) throw Error('Report timezone mismatch');
  const now = new Date();
  const end = new Date(now.getTime());
  end.setFullYear(end.getFullYear() + 2);
  const events = cal.getEvents(now, end);
  events.sort((a,b) => a.getStartTime().getTime() - b.getStartTime().getTime());
  // An empty calendar is a valid report, not a reason to retain stale events.
  const html = buildCalendarReportHtml_(events, tz);
  const files = DriveApp.getFilesByName('DB_Calendar_Report.html');
  if (!files.hasNext()) throw Error('Existing report file not found; no new file created');
  const file = files.next();
  if (files.hasNext()) throw Error('Ambiguous report files; no write performed');
  file.setContent(html);
  Logger.log(JSON.stringify({action:'HTML_UPDATED',eventCount:events.length,fileId:file.getId()}));
  return {eventCount:events.length,fileId:file.getId()};
}

// Calendar change notifications may be delayed or coalesced by Google.
function onDbCalendarUpdated(e) {
  if (!e || e.calendarId !== CC_CALENDAR_ID) throw Error('Unexpected calendar trigger');
  return ccWithLock_(() => {
    if (ccProps_().getProperty(CC_ENABLED)==='true') ccPlanLocked_(Date.now());
    return refreshCalendarReportHtmlLocked_();
  });
}

function startCalendarReportUpdates() {
  return ccWithLock_(() => {
    const existing = ccTriggers_('onDbCalendarUpdated');
    if (existing.length) throw Error('Calendar report trigger already exists');
    // Verify real report generation before adding a persistent trigger.
    const result = refreshCalendarReportHtmlLocked_();
    const trigger = ScriptApp.newTrigger('onDbCalendarUpdated').forUserCalendar(CC_CALENDAR_ID).onEventUpdated().create();
    Logger.log(JSON.stringify({action:'HTML_TRIGGER_STARTED',triggerId:trigger.getUniqueId(),result}));
    return result;
  });
}

function ccRefreshReportSafely_() {
  try { return refreshCalendarReportHtmlLocked_(); }
  catch(err) { console.error('HTML refresh failed; daily planner will retry: '+String(err)); return null; }
}




function getGermanDowShort_(date) {
  // آلمان: دوشنبه شروع هفته است، اما اینجا فقط نام روز مهم است
  const map = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
  return map[date.getDay()];
}



function buildCalendarReportHtml_(events, tz) {
  // گروه‌بندی ماه‌به‌ماه برای ساخت بخش‌های جدول
  const byMonth = {};
  events.forEach(ev => {
    const start = ev.getStartTime();
    const key = Utilities.formatDate(start, tz, "yyyy-MM");
    if (!byMonth[key]) byMonth[key] = [];
    byMonth[key].push(ev);
  });

  const monthKeys = Object.keys(byMonth).sort();

  const now = new Date();
  const generated = Utilities.formatDate(now, tz, "dd.MM.yyyy HH:mm");

  let body = '';
  monthKeys.forEach(monthKey => {
    const monthEvents = byMonth[monthKey];
    monthEvents.sort((a, b) => a.getStartTime().getTime() - b.getStartTime().getTime());

    const monthTitle = monthTitleFromKey_(monthKey); // مثل: January 2026

    body += `<div class="month">${escapeHtml_(monthTitle)}</div>\n`;
    body += `<table>
  <thead>
    <tr><th>Day</th><th>Date</th><th>Start</th><th>End</th><th>Event</th></tr>
  </thead>
  <tbody>\n`;

    monthEvents.forEach(ev => {
      const start = ev.getStartTime();
      const end = ev.getEndTime();

      const dow = getGermanDowShort_(start);
      const dateNoYear = Utilities.formatDate(start, tz, "dd.MM");
      const title = (ev.getTitle() || "").trim();

      if (ev.isAllDayEvent()) {
        let rowClass = "allday";
        if (title === "Ruhe") rowClass += " allday-ruhe";
        else if (title === "Urlaub") rowClass += " allday-urlaub";
        else if (title === "VD") rowClass += " allday-vd";
        else if (title === "WR45->") rowClass += " allday-wr45";

        body += `<tr class="${rowClass}">
  <td>${escapeHtml_(dow)}</td>
  <td>${escapeHtml_(dateNoYear)}</td>
  <td colspan="2">All-day</td>
  <td>${escapeHtml_(title)}</td>
</tr>\n`;
      } else {

        const s = Utilities.formatDate(start, tz, "HH:mm");
        const e = Utilities.formatDate(end, tz, "HH:mm");

        const startHHmm = parseInt(Utilities.formatDate(start, tz, "HHmm"), 10);
        const endHHmm = parseInt(Utilities.formatDate(end, tz, "HHmm"), 10);

        const startUnusual = startHHmm >= 1100;
        const endUnusual = endHHmm < 1500;

        const startCell = startUnusual ? `<span class="t-warn">⚠️${escapeHtml_(s)}</span>` : escapeHtml_(s);
        const endCell = endUnusual ? `<span class="t-warn">${escapeHtml_(e)}⚠️</span>` : escapeHtml_(e);

        const rowClass = (startUnusual || endUnusual) ? ` class="warn"` : "";

        body += `<tr${rowClass}>
  <td>${escapeHtml_(dow)}</td>
  <td>${escapeHtml_(dateNoYear)}</td>
  <td>${startCell}</td>
  <td>${endCell}</td>
  <td class="code">${escapeHtml_(title)}</td>
</tr>\n`;
      }
    });

    body += `  </tbody>\n</table>\n`;
  });

  const html = `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DB Calendar Report</title>
  <style>
    body { font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; margin: 16px; line-height: 1.35; }
    h1 { font-size: 18px; margin: 0 0 6px; }
    .meta { color: #666; font-size: 12px; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; border-radius: 14px; overflow: hidden; }
    th, td { padding: 10px 12px; border-bottom: 1px solid #eee; text-align: left; }
    th { background: #fafafa; font-size: 12px; color: #444; }
    td { font-variant-numeric: tabular-nums; }

    tr.warn td { background: #fff5f6; }
    .t-warn { color: #b00020; font-weight: 700; }

    /* All-day highlight colors (Google-like palette) */
    tr.allday td { font-weight: 700; }
    tr.allday-ruhe td   { color: #34A853; background: rgba(52,168,83,0.12); }
    tr.allday-urlaub td { color: #00ACC1; background: rgba(0,172,193,0.12); }
    tr.allday-vd td     { color: #F4511E; background: rgba(244,81,30,0.12); }
    tr.allday-wr45 td   { color: #FBBC04; background: rgba(251,188,4,0.16); }

    .month { margin: 18px 0 8px; font-weight: 700; }
    .code { font-weight: 700; }
  </style>

</head>
<body>
  <h1>DB Calendar Report</h1>
  <div class="meta">Generated: ${escapeHtml_(generated)}</div>

${body}
</body>
</html>`;

  return html;
}

function monthTitleFromKey_(monthKey) {
  // monthKey = "yyyy-MM"
  const parts = monthKey.split("-");
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10); // 1..12
  const months = ["January","February","March","April","May","June","July","August","September","October","November","December"];
  return `${months[m - 1]} ${y}`;
}

function escapeHtml_(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

