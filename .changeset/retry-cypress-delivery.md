---
"@jc68124/test-results-dashboard-cypress-reporter": patch
"@jc68124/test-results-dashboard-api-ingest": patch
---

Retry temporary reporter delivery failures in order so a missed run start can recover without losing later spec results. Save spec test rows atomically so overlapping deliveries do not create duplicates. Stop logging resolved Git metadata on every run.
