# @jc68124/test-results-dashboard-api-ingest

## 0.0.5

### Patch Changes

- a8e1452: Recover missing spec summaries on completion, flag incomplete reports, protect terminal results and require an actual pass for successful runs.
- 60f3869: Provide a populated D1 upgrade path, preserve runner diagnostics, retry spec loads on manual refresh and fetch lightweight spec summaries for copying results. Apply the failureMessage migration before deployment.
- 08117ce: Write run starts and spec results atomically, require a JSON delivery acknowledgement and support URL-safe custom run IDs across APIs.
- Updated dependencies [a8e1452]
- Updated dependencies [60f3869]
- Updated dependencies [08117ce]
  - @jc68124/test-results-dashboard-core@0.0.3
  - @jc68124/test-results-dashboard-db@0.0.2

## 0.0.4

### Patch Changes

- 1096b1d: Update dependencies

## 0.0.3

### Patch Changes

- 0a40bb9: Update dependencies
- 8393c5f: Retry temporary reporter delivery failures in order so a missed run start can recover without losing later spec results. Save spec test rows atomically so overlapping deliveries do not create duplicates. Stop logging resolved Git metadata on every run.

## 0.0.2

### Patch Changes

- fa736e1: Update dependencies
- Updated dependencies [fa736e1]
  - @jc68124/test-results-dashboard-core@0.0.2
