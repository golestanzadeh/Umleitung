# Dienststatistik native 0.3.0 — OWNER REVIEW ONLY
Independent non-AI Google Apps Script collection; NOT deployed, NOT activated, NOT a change to Umleitung. Prior 0.2.0 native project remains disabled. No private source data is committed. This branch is a review candidate only.

## One source of truth
Use the single owner-approved production Dienstplan.json ID and DB calendar ID configured privately. Both the existing Umleitung matcher and this collector point to the same master. Never create an operational duplicate or search for a file by name at runtime. Keep exactly one separately named latest backup, with SHA-256 equal to the current master; old candidate/backup standalone files are removed from the active folders only after verification. Do not remove source documents, geography, routing files, old code versions, or audit receipts. The statistics collector now requires only DB calendar and master JSON, not the geography source, although Umleitung still uses it.

## Owner-approved 13 items
| Item | Persisted/derived field |
|---|---|
| Work days | count kind=duty (explicit assigned driving duties); other unclassified events separate, not assumed work or rest |
| Rest days | kind=free, explicit Ruhe |
| Vacation days | kind=vacation, explicit Urlaub |
| Sickness days | kind=sick, explicit Krank |
| Duty number | duty_number |
| Duty start | start (Berlin local timestamp) |
| Elapsed duty span | planned.span_minutes, exact elapsed duration |
| Official driving time | planned.driving_minutes from official.driving |
| Official paid time | planned.paid_minutes from official.paid |
| Official break | planned.pause_minutes from official.pause |
| Total distance | planned.total_meters from official.km |
| Stationary time | planned.stationary_minutes, sum of validated stationary activity intervals, not a substitute for official break |
| Assignment revisions | immutable history, revision counter, fingerprints, latest revision only for totals |

Required date/weekday, quality/anomaly and minimal source provenance are technical bookkeeping. No end clock stored; read it only transiently to validate exact variant and calculate approved span. No trip counts, deadhead counts, route/line numbers, revenue or deadhead distance; no raw source description, full official object, payroll fields, movement time, unapproved work/unpaid/weighted fields or extra metrics. No geography reads in this collector. Source master remains untouched and retains all information needed by Umleitung. Hashes of matched source records retained for evidence, not their full contents. Missing remains null, never zero or AI guess. Planned and actual remain distinct, actual approved values are null until actual evidence exists; this code never alleges actual driving.

Schema v2 archives contain only the six numeric keys above (both planned/actual); the record/evidence allowlists reject extra keys on merge/read. The four day counts, start, duty number and change history are derived from record metadata. Unknown, conflict, missing are diagnostics, excluded from known duty sums; errors/coverage are explicit. Prior schema v1 is rejected; no migration or deletion of history is performed automatically. The owner-private archive was empty at last live review; recheck it before installation, and stop if it is not empty. Snapshot history is append-only; duplicates suppressed; disappearance not interpreted as rest/deletion of a historical record.

## Proposed scheduling; not approved or enabled
Owner states current-day calendar is finalized before the working morning; modifications generally happen the prior day and an existing script deletes completed events shortly after the end. Consequently 10-minute polling is unnecessary. **Do not choose/enable a time yet**: first, while owner is at laptop, inspect the existing cleanup project and trigger(s) read-only, earliest duty start, all-day event handling, cross-midnight shifts and exact deletion conditions; do not edit or run the cleanup code. Select an early daily Berlin hour with safety margin before earliest deletion/start; account for Google time-driven execution window. One daily time trigger then suffices for the stated workflow, with initial bootstrap of published future assignments and follow-up daily capture. New calendar event trigger removed in this proposal. Unexpected same-day changes could be missed; handle separately if assumptions change. No guarantee of exact trigger minute/delivery.

The candidate requires explicit private DS_APPROVED_DAILY_SCHEDULE property containing {ownerApproved:true,hourBerlin: integer 0..23}, set ONLY after human review/approval and confirmation of schedule. No write-capable capture or activation without this gate. No production triggers or archive writes today. On approval, install source + manifest into the existing separate statistics project after exact live backup, then verify private config, preview (only with separate owner approval), bootstrap, one daily trigger and subsequent native heartbeat. A failure retains previously committed archive. Read-only Umleitung matcher and existing calendar-cleanup script stay unchanged. Legacy config geoId may be present but ignored; document eventual removal during owner-supervised review. Never copy secrets or actual IDs to public GitHub.

## Local review
- Engine.gs: deterministic matching and schema, no Google services.
- Cloud.gs: Calendar read, master read, private Drive archive, schedule gate and one daily trigger installer, no calendar writes.
- appsscript.json: Berlin/V8, Calendar and Drive v3 advanced services, existing approved read/app-file scopes.
- test_engine.cjs: run with Node.js, synthetic cases. Optional external private fixture paths and independently accepted expected values, never commit those files.
- test_cloud.cjs: synthetic service mocks, no network/Google traffic. Trigger tests are simulations only.
- Previous 0.2.0 source and receipts preserved separately; current live project not changed by this candidate.

```sh
node test_engine.cjs
node test_cloud.cjs
# optional owner-only fixture paths, no data included:
node test_engine.cjs /private/master.json /private/calendar.json /private/expected.json
sha256sum Engine.gs Cloud.gs appsscript.json test_engine.cjs test_cloud.cjs README.md
```

## Handoff / synchronization
When laptop is online and owner can observe: inventory both project folders and Drive using relative-path manifests, file size and SHA-256, with file counts. Export exact live Apps Script sources/manifest (including owner-only setup wrapper) and actual project/trigger configuration without secrets. Compare against previous receipt. Copy source/docs and latest master/one-backup to appropriate paths, reconcile explicit extra copies only after verifying active references; avoid automatic broad deletion or overwriting local uncommitted changes. Maintain public GitHub code/docs separately from private source/receipts/config and owner-only sync manifest; never publish private schedules or source IDs. Report verified counts, mismatches and hashes, not assumed sync. Commit/review the candidate in dedicated branch; main remains unchanged. Final live install, manual execution and trigger activation remain separate owner approvals.
