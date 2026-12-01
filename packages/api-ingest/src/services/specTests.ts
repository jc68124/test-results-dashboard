import type { SpecFinishEvent } from '@jc68124/test-results-dashboard-core';

export async function replaceSpecTests(d1: D1Database, specId: number, tests: SpecFinishEvent['payload']['tests']) {
	// A retry can overlap a request whose response was lost. Keep the deletion and all
	// inserts in one atomic D1 batch so two deliveries cannot interleave their test rows.
	const batch = [d1.prepare('DELETE FROM "SpecTest" WHERE "specId" = ?').bind(specId)];
	let offset = 0;

	for (const chunk of chunkTests(tests)) {
		batch.push(d1.prepare(`
			INSERT INTO "SpecTest" ("specId", "status", "duration", "message")
			SELECT ?, json_extract(value, '$.status'), COALESCE(json_extract(value, '$.duration'), 0),
				json_extract(value, '$.displayError')
			FROM json_each(?)
			ORDER BY key
		`).bind(specId, chunk.json));

		// Test IDs are assigned in input order. Match the rows created for this chunk
		// to the original arrays; the batch prevents any concurrent writes to this spec.
		const testRows = `
			WITH test_rows AS (
				SELECT id, ROW_NUMBER() OVER (ORDER BY id) - 1 AS position
				FROM (
					SELECT id FROM "SpecTest" WHERE "specId" = ? ORDER BY id LIMIT ? OFFSET ?
				)
			)
		`;

		batch.push(
			d1.prepare(`${testRows}
				INSERT INTO "SpecTestTitlePart" ("specTestId", "position", "value")
				SELECT test_rows.id, title.key, title.value
				FROM test_rows
				JOIN json_each(?) AS test ON test.key = test_rows.position
				JOIN json_each(test.value, '$.title') AS title
			`).bind(specId, chunk.count, offset, chunk.json),
			d1.prepare(`${testRows}
				INSERT INTO "SpecTestAttempt" ("specTestId", "status", "message")
				SELECT test_rows.id,
					COALESCE(json_extract(attempt.value, '$.state'), json_extract(test.value, '$.status')),
					CASE WHEN json_extract(attempt.value, '$.state') = 'failed'
						THEN json_extract(test.value, '$.displayError') END
				FROM test_rows
				JOIN json_each(?) AS test ON test.key = test_rows.position
				JOIN json_each(test.value, '$.attempts') AS attempt
				ORDER BY test_rows.position, attempt.key
			`).bind(specId, chunk.count, offset, chunk.json),
		);
		offset += chunk.count;
	}

	await d1.batch(batch);
}

function* chunkTests(tests: SpecFinishEvent['payload']['tests']) {
	// Keep bound JSON values under D1's 2 MB limit, including UTF-8 error messages.
	const encoder = new TextEncoder();
	let bytes = 2;
	let chunk: string[] = [];

	for (const { title, status, duration, displayError, attempts } of tests) {
		const json = JSON.stringify({ title, status, duration, displayError, attempts });
		const size = encoder.encode(json).byteLength + 1;

		if (chunk.length && bytes + size > 1_000_000) {
			yield { json: `[${chunk.join(',')}]`, count: chunk.length };
			chunk = [];
			bytes = 2;
		}

		chunk.push(json);
		bytes += size;
	}

	if (chunk.length) {
		yield { json: `[${chunk.join(',')}]`, count: chunk.length };
	}
}
