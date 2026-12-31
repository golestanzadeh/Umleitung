# Native daily deployment

The 0.3.0 review candidate was subsequently installed in the existing separate Apps Script project after explicit owner approval. The repository's immutable candidate source and original review README remain unchanged for reproducibility. This document records the generic deployment procedure; all deployment IDs, execution receipts, personal calendar data, exact owner configuration and source archive are in owner-private documentation only.

## Procedure and checks

1. Confirm existing project is independent, its trigger list is empty, the archive is empty or compatible with schema v2, and the previous code/manifest is backed up and fingerprinted. Keep production source master read-only.
2. Install exact `Engine.gs` and `Cloud.gs` from the accepted candidate. The owner-private wrapper validates configured references and invokes the dry-run review, without provisioning another archive. Compare actual editor buffer with intended source before saving. Keep the existing manifest and approved scopes unchanged.
3. Run the review function; validate known sums and explicitly retain unknown data rather than fabricating it. Preview creates no statistics snapshot. Verify the approved metric allowlist and separation of planned and actual data.
4. Set `DS_APPROVED_DAILY_SCHEDULE` only with owner approval (`ownerApproved: true`, `hourBerlin` integer from the approved Berlin schedule). Run `activateDienststatistik` once. It bootstraps the published plan into owner-private JSON and installs exactly one daily `captureDienststatistik` time-driven trigger (Head). No ten-minute polling or Calendar update trigger.
5. Verify the native execution success, `DS_LAST_OK`, archive ID/checksum/visibility, trigger list and selected daily interval. The first unattended run is separately checked; success of the manual bootstrap does not imply it has occurred.

## Storage and recovery

Append-only JSON snapshots use schema v2: changes create a new verified snapshot, unchanged days do not produce duplicate revisions. The current head retains prior history. The collector reads future assignments before existing calendar cleanup removes completed events. Year partitioning is a possible future optimization, not part of this deployment. `pauseDienststatistik` removes only its own triggers and preserves the archive; do not activate the old 0.2.0 collector against a schema v2 archive. Restore code only from a verified backup and owner-supervised recovery. No change to Umleitung, calendar deletion, calendar reporting or web viewer is required.

## Observed acceptance

The exact deployed candidate passed a native dry-run and manual bootstrap. A private JSON snapshot checksum was verified independently against Drive metadata, and the project UI showed one daily trigger. Unattended execution still requires observation. No private source data, actual schedule, file IDs, or credentials are recorded in this public repository.
