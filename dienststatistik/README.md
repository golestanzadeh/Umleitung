# Dienststatistik — 0.1.0 review candidate

Independent, standard-library Python 3.11+ planned-duty statistics. No network calls, credentials, calendar mutations, or automatic deployment in this branch. Inputs are supplied by an authorized external read-only collector. Never commit live calendars, authentic source files, source IDs, workplace records, or ledger snapshots to this public repository.

## Data contract

- Input calendar: complete Google Calendar event results, normalized as an array of event objects or an object with `events` and no next-page token. Collector must verify the exact authorized work calendar, collect all pages, and abort on read error. A calendar event is a *planned assignment*, not a timecard. Cancelled or tentative events are not accepted as active. A missing event does not establish a day off or cancel a previously archived assignment. All-day events use exclusive end dates. Timed events are assigned to their local start date, including an overnight end.
- Input reference: accepted master JSON with `metadata.status = PRODUCTION_AUTHORIZED`, date-index mapping exact full duty number to exact variant, `duties` entries with accepted operational status, valid dates, canonical description, official fields, and activities. The calendar decides which duty is assigned; the reference supplies detail only after exact date, ID, start/end/day offset, and canonical description match. Only a documented final DAILY_OVERRIDE marker is stripped for comparison. Corrected owner-authorized master variants are explicitly provisional; never use superseded annual values for missing corrected fields.
- Optional geography: named variant, unique direct PDF selection, matching complete trip number (or the approved last-three-digit shorthand), exact endpoints and first/last stop times, unique candidate. Explicit master line takes precedence. Candidate geography is not independently re-audited; unresolved lines remain partial, never inferred from geographical proximity. Route mapping alone does not establish distance.
- Ledger: JSON schema_version 1, `days[ISO date]` is a chronological list of revisions (one latest record). Each has capture time, record fingerprint, previous reliable revision reference; previous records are immutable. Fingerprint is SHA256 of canonical UTF-8 JSON (sorted keys, compact separators). Master/geo hashes are SHA256 of original bytes. Calendar fingerprint covers relevant event details with source event ID, revision and update time separately. One snapshot contains all history up to that capture and links to previous ledger canonical digest. Validated unique chain head is used for reports; forks or missing parents block automatic writes. Exact rerun is a no-op. No deletion from the archive based on absence in the transient calendar. Conflicting events or invalid explicit source observations are marked unresolved; previous reliable record is preserved in history rather than silently used as current truth.
- `actual` is separate and null until an authorized actual-work/timecard/odometer source is supplied. Frozen master official values remain planned reference, not independently certified payroll. No assumption that last archived plan is actual.

## Metrics
All durations are integer minutes and distances integer meters. Official H.MM is hours/minutes, not decimal hours; e.g. 7.48 is 468 minutes. Decimal kilometers scale exactly to integer meters; never float-round. Missing means JSON null, not zero. Day counts are grouped by explicit classification, not guessed from blank dates.

| Requested metric | Field / definition |
|---|---|
| Datum/Wochentag | Local ISO date and German weekday |
| Dienstnummer | Exact 7-digit assignment and variant |
| Arbeitstage | Count `duty` (planned driving Dienst days); other timed assignments are separate unresolved, not automatically free or paid |
| Freie/Urlaub/Krankheitstage | Explicit all-day labels only; unknown/other codes kept verbatim |
| Dienstbeginn/-ende | Calendar offset-bearing timestamps |
| Dienstspanne | UTC elapsed instant difference (DST safe); official shift stored separately |
| Arbeitszeit | Unknown absent independently defined work-time data |
| Lenkzeit | Official reference `driving`; separate movement minutes from validated activities, not legal/actual driving |
| Bezahlte Arbeitszeit | Official `paid` planning value; no payroll claim |
| Unbezahlte Zeit | Unknown; span minus paid is not certified unpaid time |
| Gesamtkilometer | Official `km` total, corrected/provisional label when applicable |
| Nutzfahrt-/Leerfahrtkilometer | Unknown without per-movement distance; never derive from movement durations |
| Anzahl der Fahrten | Counts of structured `trip` and separately `non_revenue`; no stationary/gap count |
| Pausen | Official `pause` planning value, not statutory rest proof |
| Standzeiten | Sum of all validated stationary intervals, including preparation/closing when explicitly present; not legal breaks |
| Unterbrechungen | Unknown; no authoritative split of stationary intervals |
| Liniennummern | Explicit or strict unique direct-evidence lines, list and count of missing trip lines; period line-days are not trip counts |
| Dienständerungen | Revision history, report changed dates (may include evidence revisions, not only duty changes) |
| Supplementary | Official other/weighted, all movement minutes, evidence hashes, coverage and unresolved issues |

Reports aggregate latest revisions over inclusive custom dates, by integer units. `known_sum` is a partial sum if unknown days remain; `complete_total` null if coverage is incomplete. Explicit non-duty days do not contribute to duty metrics. Missing date coverage is explicit. No legal inference or actual-work total.

## CLI
```sh
python3 -m unittest -v
python3 dienststatistik.py capture --calendar calendar.json --master master.json --geo geography.json --captured-at 2027-01-01T04:00:00Z --start 2027-01-01 --end 2027-12-31 > candidate.json
python3 dienststatistik.py capture --calendar calendar.json --master master.json --geo geography.json --ledger previous.json --captured-at 2027-01-02T04:00:00Z --end 2027-12-31 > next.json
python3 dienststatistik.py head snapshot-*.json > restored.json
python3 dienststatistik.py report --ledger restored.json --start 2027-01-01 --end 2027-01-31
```
Never redirect output to the same previous input file. Collector must verify source identity and completeness, compare previous ledger digest, save a new immutable snapshot only on changed content, read back and hash-check it, and confirm the unique head. Keep previous files. Re-read all future available assignments before cleanup and again periodically; capture revisions promptly. A short-lived assignment created and deleted entirely between successful reads may be missed: event-driven capture where available or coordinated import is required for stronger guarantees. Do not edit the existing calendar cleanup or operational engine. Deployment and scheduler require separate owner approval. Actual scheduling/tool access and real integration must be tested separately.

## Test status
Synthetic unit tests cover exact variant, units, matching, day codes, absence, conflicts, correction, missing values, overnight, idempotency, history and archive integrity. Only test fixtures are in the repository. Real test receipt and private data remain in the owner's private storage.
