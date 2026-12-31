"""Deterministic planned-duty ledger, no network or writes except CLI output."""
import argparse, datetime as dt, hashlib, json, re
from collections import defaultdict, Counter
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo
TZ=ZoneInfo("Europe/Berlin")
START="2027-01-01"
DAYS=["Montag","Dienstag","Mittwoch","Donnerstag","Freitag","Samstag","Sonntag"]
METRICS=("span_minutes","official_shift_minutes","work_minutes","driving_minutes","paid_minutes","unpaid_minutes","total_meters","revenue_meters","deadhead_meters","trip_count","deadhead_count","pause_minutes","stationary_minutes","interruption_minutes","movement_minutes","other_minutes","weighted_minutes")
LABELS={"ruhe":"free","urlaub":"vacation","u":"vacation","krank":"sick","krankheit":"sick","kon":"sick","krankgeschrieben":"sick"}
def canonical(x): return json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode()
def digest(x): return hashlib.sha256(canonical(x)).hexdigest()
def clock(s):
    if not re.fullmatch(r"\d{2}:\d{2}",s): raise ValueError("bad clock")
    h,m=map(int,s.split(":"))
    if h>24 or m>59 or h==24 and m: raise ValueError("bad clock")
    return h*60+m
def hm(s):
    if s is None:return None
    if not re.fullmatch(r"\d+\.\d{2}",str(s)):raise ValueError("bad H.MM")
    h,m=map(int,str(s).split("."))
    if m>=60:raise ValueError("bad H.MM minutes")
    return h*60+m
def meters(s):
    if s is None:return None
    n=Decimal(str(s))*1000
    if n<0 or n!=n.to_integral_value():raise ValueError("invalid distance")
    return int(n)
def zoned(s):
    z=dt.datetime.fromisoformat(s.replace("Z","+00:00"))
    if z.tzinfo is None:raise ValueError("missing timezone")
    return z.astimezone(TZ)
def day_range(a,b):
    a,b=dt.date.fromisoformat(a),dt.date.fromisoformat(b)
    if a>b:raise ValueError("reversed range")
    while a<=b:
        yield a.isoformat();a+=dt.timedelta(days=1)
def blank():return dict.fromkeys(METRICS)
def record(day,ev,master,master_sha,geo=None,geo_sha=None):
    title=ev["summary"].strip(); label=title.casefold()
    allday=bool(ev.get("start_date"))
    rec={"date":day,"weekday":DAYS[dt.date.fromisoformat(day).weekday()],"assignment":title,"kind":"unknown","duty_number":None,"variant":None,"quality":"unresolved","planned":blank(),"actual":dict.fromkeys(METRICS),"actual_status":"not_observed","lines":None,"lines_complete":False,"issues":[],"evidence":{"calendar_event_id":ev["id"],"calendar_etag":ev.get("etag"),"calendar_updated":ev.get("updated"),"calendar_digest":digest({k:ev.get(k) for k in ("id","summary","start","end","description","start_date","end_date")})}}
    p=rec["planned"]
    if allday:
        rec["kind"]=LABELS.get(label,"unknown");rec["quality"]="calendar_only"
        if rec["kind"]=="unknown":rec["issues"].append("UNCLASSIFIED_ALL_DAY")
        return rec
    st,en=zoned(ev["start"]),zoned(ev["end"])
    rec.update(start=st.isoformat(),end=en.isoformat())
    sec=(en.astimezone(dt.timezone.utc)-st.astimezone(dt.timezone.utc)).total_seconds()
    if sec<=0 or sec%60 or ev.get("end_time_unspecified"):raise ValueError("invalid span")
    p["span_minutes"]=int(sec//60)
    if not re.fullmatch(r"\d{7}",title):
        rec["issues"].append("UNCLASSIFIED_TIMED_EVENT")
        return rec
    rec.update(kind="duty",duty_number=title)
    key=master["calendar_index"].get(day,{}).get(title);d=master["duties"].get(key)
    if not d or d.get("operational_status")!="SOURCE_GEOMETRY_LABEL_CONTINUITY_PASS" or day not in d.get("valid_dates",[]) or str(d.get("duty_id"))!=title:
        rec["issues"].append("NO_ACCEPTED_EXACT_VARIANT");return rec
    rec["variant"]=key
    desc=(ev.get("description") or "").removesuffix("\nDienstplan-Calendar DAILY_OVERRIDE")
    if st.strftime("%H:%M")!=d["start"] or en.strftime("%H:%M")!=d["end"] or (en.date()-st.date()).days!=d.get("end_day_offset",0) or desc!=d.get("description"):
        rec["issues"].append("CALENDAR_MASTER_MISMATCH");return rec
    rec["quality"]="matched_plan";rec["evidence"]["master_sha256"]=master_sha
    rec["evidence"]["variant_digest"]=digest(d)
    if d.get("source_correction"):
        if not d["source_correction"].get("owner_authorized"):raise ValueError("unapproved correction")
        rec["quality"]="provisional_corrected_plan"
        rec["evidence"]["correction"]={k:d["source_correction"].get(k) for k in ("source_sha256","source_valid_date","scope")}
    o=d["official"];rec["official_raw"]=o;rec["financial_status"]=d.get("financial_status")
    p.update(total_meters=meters(o.get("km")),official_shift_minutes=hm(o.get("shift")),paid_minutes=hm(o.get("paid")),driving_minutes=hm(o.get("driving")),pause_minutes=hm(o.get("pause")),other_minutes=hm(o.get("other")),weighted_minutes=hm(o.get("weighted")))
    # Paid values are official plan values, not payroll verification. No inference of legal work/unpaid time.
    activities=d.get("activities",[])
    kinds=Counter();mins=Counter();cursor=clock(d["start"]); end=clock(d["end"])+1440*d.get("end_day_offset",0)
    lines=[];unresolved=0
    g=(geo or {}).get("variants",{}).get(key,{})
    direct=g.get("direct_pdf") or {}
    for a in activities:
        b=clock(a["start"]);c=clock(a["end"])
        while b<cursor:b+=1440
        while c<b:c+=1440
        if b!=cursor or c>end or c==b:raise ValueError("invalid activity continuity")
        cursor=c;kind=a["kind"]
        if kind not in ("trip","non_revenue","stationary"):raise ValueError("unknown activity")
        kinds[kind]+=1;mins[kind]+=c-b
        if kind=="stationary" and a.get("minutes")!=c-b:raise ValueError("stationary duration mismatch")
        if kind=="trip":
            line=a.get("line")
            if not line:
                # Use direct variant evidence only with full identifiers, endpoints and exact times.
                raw=re.fullmatch(r"[A-Z]*(\d{7}|\d{3})\*?",str(a.get("raw_code","")))
                matches=[t for t in direct.get("trips",[]) if raw and (str(t.get("trip_id"))==raw.group(1) if len(raw.group(1))==7 else str(t.get("trip_id"))[-3:]==raw.group(1)) and t.get("origin")==a.get("origin") and t.get("destination")==a.get("destination") and t.get("stops") and t["stops"][0].get("time")==a["start"] and t["stops"][-1].get("time")==a["end"] and t.get("line")]
                if g.get("direct_selection")=="unique" and len(matches)==1:
                    line=matches[0]["line"];rec["evidence"]["geography_sha256"]=geo_sha;rec["evidence"]["geography_pdf_sha256"]=direct.get("sha256")
            if line:lines.append(str(line))
            else:unresolved+=1
    if not activities or cursor!=end:raise ValueError("incomplete activity timeline")
    p.update(trip_count=kinds["trip"],deadhead_count=kinds["non_revenue"],stationary_minutes=mins["stationary"],movement_minutes=mins["trip"]+mins["non_revenue"])
    rec["lines"]=sorted(set(lines)) if lines else None;rec["lines_complete"]=unresolved==0;rec["line_unresolved_trips"]=unresolved
    if unresolved:rec["issues"].append("PARTIAL_LINE_COVERAGE")
    # Distances per movement, legally defined work, unpaid intervals and interruptions are not supplied.
    return rec
def build(events,master,master_sha,geo=None,geo_sha=None,start=START,end="2027-12-31"):
    if master.get("metadata",{}).get("status")!="PRODUCTION_AUTHORIZED":raise ValueError("master not accepted")
    groups=defaultdict(list)
    for e in events:
        if e.get("status")!="confirmed":continue
        if e.get("start_date"):
            dates=day_range(e["start_date"],(dt.date.fromisoformat(e["end_date"])-dt.timedelta(days=1)).isoformat())
        else:dates=[zoned(e["start"]).date().isoformat()]
        for day in dates:
            if max(start,START)<=day<=end:groups[day].append(e)
    out={}
    for day,entries in sorted(groups.items()):
        if len(entries)!=1:
            out[day]={"date":day,"weekday":DAYS[dt.date.fromisoformat(day).weekday()],"kind":"conflict","quality":"unresolved","planned":blank(),"actual":blank(),"actual_status":"not_observed","issues":["MULTIPLE_EVENTS"],"evidence":{"event_ids":sorted(e["id"] for e in entries)}};continue
        try:out[day]=record(day,entries[0],master,master_sha,geo,geo_sha)
        except (ValueError,KeyError,TypeError) as err:
            out[day]={"date":day,"weekday":DAYS[dt.date.fromisoformat(day).weekday()],"kind":"unknown","quality":"unresolved","planned":blank(),"actual":blank(),"actual_status":"not_observed","issues":["SOURCE_VALIDATION_FAILED"],"evidence":{"event_id":entries[0].get("id")}}
    return out
def validate_ledger(ledger):
    if not ledger:return
    if ledger.get("schema_version")!=1 or not isinstance(ledger.get("days"),dict):raise ValueError("invalid ledger")
    for day,history in ledger["days"].items():
        if dt.date.fromisoformat(day).isoformat()!=day or day<START or not history:raise ValueError("invalid day")
        for i,v in enumerate(history,1):
            if v.get("revision")!=i or v["record"]["date"]!=day or v.get("fingerprint")!=digest(v["record"]):raise ValueError("ledger integrity error")
def merge(ledger,records,captured_at):
    # Return new object; existing history immutable, no deletion from calendar disappearance.
    validate_ledger(ledger);zoned(captured_at)
    result=json.loads(json.dumps(ledger)); result.setdefault("schema_version",1);days=result.setdefault("days",{})
    for day,rec in records.items():
        history=days.setdefault(day,[])
        fp=digest(rec)
        if history and history[-1]["fingerprint"]==fp:continue
        previous_reliable=next((v["revision"] for v in reversed(history) if v["record"]["quality"] in ("matched_plan","provisional_corrected_plan","calendar_only")),None)
        history.append({"revision":len(history)+1,"captured_at":captured_at,"fingerprint":fp,"record":rec,"previous_reliable_revision":previous_reliable})
    if result!=ledger:
        result["parent_digest"]=digest(ledger) if ledger else None
        result["captured_at"]=captured_at
    return result
def select_head(snapshots):
    """Select unique valid immutable chain head; no guessing on forks."""
    if not snapshots:return {}
    index={}
    for snap in snapshots:
        validate_ledger(snap);index[digest(snap)]=snap
    referenced=set()
    for fp,snap in index.items():
        parent=snap.get("parent_digest")
        if parent is not None:
            if parent not in index or parent==fp:raise ValueError("missing or invalid parent")
            referenced.add(parent)
            old=index[parent]["days"]
            if any(snap["days"].get(day,[])[:len(revs)]!=revs for day,revs in old.items()):raise ValueError("history changed")
    heads=set(index)-referenced
    if len(heads)!=1:raise ValueError("archive fork or empty head")
    head=heads.pop();seen=set();cursor=head
    while cursor is not None:
        if cursor in seen:raise ValueError("archive cycle")
        seen.add(cursor);cursor=index[cursor].get("parent_digest")
    if seen!=set(index):raise ValueError("unconnected archive")
    return index[head]
def report(ledger,start,end):
    validate_ledger(ledger)
    dates=list(day_range(start,end));counts=Counter();line_counts=Counter();missing_dates=[];line_partial=[];changed=[];coverage={k:{"known_sum":0,"known_days":0,"unknown_days":0} for k in METRICS};issues={}
    for day in dates:
        h=ledger.get("days",{}).get(day)
        if not h:counts["missing"]+=1;missing_dates.append(day);continue
        r=h[-1]["record"];counts[r["kind"]]+=1
        if len(h)>1:changed.append(day)
        if r["kind"]=="duty":
            line_counts.update(r.get("lines") or [])
            if not r.get("lines_complete"):line_partial.append(day)
        if r["issues"]:issues[day]=r["issues"]
        if r["kind"] in ("free","vacation","sick"):continue
        for k,v in r["planned"].items():
            c=coverage[k]
            if v is None:c["unknown_days"]+=1
            else:c["known_days"]+=1;c["known_sum"]+=v
    for c in coverage.values():
        c["unknown_days"]+=counts["missing"]
        if not c["known_days"]:c["known_sum"]=None
        c["complete_total"]=c["known_sum"] if c["unknown_days"]==0 else None
    return {"start":start,"end":end,"calendar_days":len(dates),"day_counts":{k:counts[k] for k in ("duty","free","vacation","sick","unknown","conflict","missing")},"changed_dates":changed,"missing_dates":missing_dates,"line_days":dict(line_counts),"line_partial_dates":line_partial,"metrics":coverage,"issues":issues,"actual_status":"not_observed","note":"planned only; known sums are partial when unknown_days > 0"}
def read(path):return json.loads(Path(path).read_text())
def main():
    ap=argparse.ArgumentParser();sub=ap.add_subparsers(dest="cmd",required=True)
    b=sub.add_parser("capture");b.add_argument("--calendar",required=True);b.add_argument("--master",required=True);b.add_argument("--geo");b.add_argument("--ledger");b.add_argument("--captured-at",required=True);b.add_argument("--start",default=START);b.add_argument("--end",default="2027-12-31")
    h=sub.add_parser("head");h.add_argument("snapshots",nargs="+")
    r=sub.add_parser("report");r.add_argument("--ledger",required=True);r.add_argument("--start",required=True);r.add_argument("--end",required=True)
    a=ap.parse_args()
    if a.cmd=="capture":
        raw=Path(a.master).read_bytes();gr=Path(a.geo).read_bytes() if a.geo else None
        cal=read(a.calendar)
        if isinstance(cal,dict):
            if cal.get("next_page_token"):raise ValueError("incomplete calendar page")
            cal=cal["events"]
        rec=build(cal,json.loads(raw),hashlib.sha256(raw).hexdigest(),json.loads(gr) if gr else None,hashlib.sha256(gr).hexdigest() if gr else None,a.start,a.end)
        out=merge(read(a.ledger) if a.ledger else {},rec,a.captured_at)
    elif a.cmd=="head":out=select_head([read(p) for p in a.snapshots])
    else:out=report(read(a.ledger),a.start,a.end)
    print(json.dumps(out,ensure_ascii=False,indent=2))
if __name__=="__main__":main()
