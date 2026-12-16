import type { RunInfo } from '@jc68124/test-results-dashboard-core';

// Match the sortable UTC format used by the Prisma D1 adapter.
export function timestamp(value?: string): string {
	return (value ? new Date(value) : new Date()).toISOString().replace('Z', '+00:00');
}

export const openRun = `"status" IN ('running', 'timedOut')`;

// Execute before closing the run, in the same D1 batch. A concurrent cancellation
// or duplicate finish must leave the original attributes alone.
export function attributeWrites(d1: D1Database, runId: number, attributes: RunInfo['attributes']) {
	if (attributes === undefined) return [];

	return [
		d1.prepare(`DELETE FROM "RunAttribute" WHERE "runId" = ?
			AND EXISTS (SELECT 1 FROM "Run" WHERE id = ? AND ${openRun})`).bind(runId, runId),
		d1.prepare(`INSERT INTO "RunAttribute" ("runId", "key", "value", "showOnRunList", "position")
			SELECT ?, json_extract(value, '$.key'), json_extract(value, '$.value'),
				COALESCE(json_extract(value, '$.showOnRunList'), 0), key
			FROM json_each(?) WHERE EXISTS (SELECT 1 FROM "Run" WHERE id = ? AND ${openRun})`)
			.bind(runId, JSON.stringify(attributes), runId),
	];
}
