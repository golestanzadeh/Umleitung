# Dienststatistik native 0.3.1 — current date only

Supersedes 0.3.0's future-plan bootstrap. The owner's published monthly plans can change. Persist only the present Berlin calendar date, starting at the configured statistics start date; no advance registration of future dates and no automatic backfill of earlier dates. Before the start date, capture is a no-op; review may preview the first date without saving. The existing one-per-day trigger stays unchanged. Calendar reads may use broadened UTC bounds but the engine accepts only the single target local date.

If a successful read yields no event, preserve an existing same-day record; otherwise record explicit unknown/null and `NO_CALENDAR_EVENT`. A failed read does not modify the archive. Repeated identical data does not produce duplicate revisions. Prior records and planned-vs-actual separation are preserved. Engine.gs and appsscript.json are unchanged; Cloud.gs makes the scoped collection change. The previously approved metric allowlist is unchanged. The collector does not write Calendar or the master, and no new privileges are requested.

## Checks performed

Eight isolated mocked tests passed using the actual candidate Engine.gs and Cloud.gs: pre-start review preview only first date without archive; pre-start activation creates one daily trigger without archive; first-day capture only that date even if future events returned; identical repeat produces no duplicate; next-date capture uses latest plan and preserves prior day; absent same-day data preserves the existing record; empty current date is explicit unknown/null; source failure leaves archive intact and releases lock.

Native install was verified by editor readback. The manual pre-start review returned exactly one date and no anomalies; manual capture logged NOT_STARTED. The previous pre-start snapshot was moved out of the operational archive intact, not deleted. The existing one daily trigger remains active against Head. Actual unattended capture remains to be verified. No personal data, IDs, private configuration, or operational receipts are stored here. Private receipt contains exact combined code and hashes.
