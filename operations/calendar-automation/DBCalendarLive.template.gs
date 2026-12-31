// PUBLIC REFERENCE TEMPLATE ONLY. Private identifiers removed; do not deploy without owner configuration and review.
// DB Calendar Live v1.0.0 — owner-only, read-only viewer.
// This project does not write Drive, modify Calendar, or create triggers.
const REPORT_FILE_ID = 'REPLACE_WITH_OWNER_HTML_FILE_ID';
function doGet() {
  return HtmlService.createHtmlOutput(`<!doctype html><html lang="de"><head><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{margin:0;height:100%;font:13px system-ui,sans-serif;background:#fff}body{display:flex;flex-direction:column;height:100dvh}.bar{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:8px 12px;background:#f5f6f7;border-bottom:1px solid #ddd;color:#444}.bar button{font:inherit;padding:5px 9px;border:1px solid #bbb;background:white;border-radius:6px}iframe{width:100%;flex:1;min-height:0;border:0}#status{overflow-wrap:anywhere}.error{color:#a30000}</style></head><body>
    <div class="bar"><span id="status" role="status">Lade aktuellen Bericht…</span><button id="refresh" type="button">Aktualisieren</button></div><iframe id="report" title="DB Calendar Report" sandbox="" referrerpolicy="no-referrer"></iframe>
    <script>
    const statusEl=document.getElementById('status'),frame=document.getElementById('report'),button=document.getElementById('refresh');
    let busy=false,lastRequest=0,lastHtml='',lastChecked='';
    function refresh(force){
      if(busy||document.hidden||(!force&&Date.now()-lastRequest<2000))return;
      lastRequest=Date.now();busy=true;button.disabled=true;statusEl.className='';statusEl.textContent='Aktualisiere…';
      google.script.run.withSuccessHandler(function(result){
        if(result.html!==lastHtml){frame.srcdoc=result.html;lastHtml=result.html;}
        lastChecked=result.checked;statusEl.textContent='Geprüft: '+result.checked+' • Datei: '+result.modified;
        busy=false;button.disabled=false;
      }).withFailureHandler(function(){
        statusEl.className='error';statusEl.textContent='Abruf fehlgeschlagen'+(lastChecked?' • letzter Abruf: '+lastChecked:'');busy=false;button.disabled=false;
      }).readReport();
    }
    button.addEventListener('click',()=>refresh(true));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh(false);});
    window.addEventListener('pageshow',()=>refresh(false));window.addEventListener('focus',()=>refresh(false));
    refresh(true);
    </script></body></html>`).setTitle('DB Calendar Live').addMetaTag('viewport','width=device-width, initial-scale=1');
}
function readReport(){
  const file=DriveApp.getFileById(REPORT_FILE_ID);
  if(file.getName()!=='DB_Calendar_Report.html'||file.getMimeType()!=='text/html')throw Error('Unexpected report file');
  const html=file.getBlob().getDataAsString('UTF-8');
  if(!/^<!doctype html>/i.test(html)||!/<head>/i.test(html)||!/<title>DB Calendar Report<\/title>/i.test(html))throw Error('Invalid report format');
  // Render the stored report in a sandboxed frame, with external resources blocked.
  const safe=html.replace(/<head>/i,"<head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">");
  const fmt=d=>Utilities.formatDate(d,'Europe/Berlin','dd.MM HH:mm:ss');
  return {html:safe,modified:fmt(file.getLastUpdated()),checked:fmt(new Date())};
}
