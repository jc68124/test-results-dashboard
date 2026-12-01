# @jc68124/test-results-dashboard-cypress-reporter

## 0.0.3

### Patch Changes

- 8393c5f: Retry temporary reporter delivery failures in order so a missed run start can recover without losing later spec results. Save spec test rows atomically so overlapping deliveries do not create duplicates. Stop logging resolved Git metadata on every run.

## 0.0.2

### Patch Changes

- Updated dependencies [fa736e1]
  - @jc68124/test-results-dashboard-core@0.0.2
