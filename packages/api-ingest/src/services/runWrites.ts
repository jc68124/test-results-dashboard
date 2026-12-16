import type { RunInfo } from '@jc68124/test-results-dashboard-core';

// Match the sortable UTC format used by the Prisma D1 adapter.
export function timestamp(value?: string): string {
	return (value ? new Date(value) : new Date()).toISOString().replace('Z', '+00:00');
}

export const openRun = `"status" IN ('running', 'timedOut')`;

// Resolve the internal ID inside the batch so newly created runs and existing
// runs use the same project and status guards.
export function attributeWrites(
	d1: D1Database,
	publicId: string,
	projectId: number,
	attributes: RunInfo['attributes'],
) {
	if (attributes === undefined) return [];

	const target = `SELECT id FROM "Run" WHERE publicId = ? AND projectId = ? AND ${openRun}`;
	return [
		d1.prepare(`DELETE FROM "RunAttribute" WHERE "runId" IN (${target})`).bind(publicId, projectId),
		d1.prepare(`INSERT INTO "RunAttribute" ("runId", "key", "value", "showOnRunList", "position")
			SELECT r.id, json_extract(value, '$.key'), json_extract(value, '$.value'),
				COALESCE(json_extract(value, '$.showOnRunList'), 0), key
			FROM (${target}) AS r CROSS JOIN json_each(?)`)
			.bind(publicId, projectId, JSON.stringify(attributes)),
	];
}
