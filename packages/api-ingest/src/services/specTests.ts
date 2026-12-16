import { openRun } from './runWrites.js';
import type { SpecFinishEvent } from '@jc68124/test-results-dashboard-core';

const MAX_CHUNK_BYTES = 1_000_000;
// D1 limits a string or row to 2 MB. Leave room for the other columns and row overhead.
const MAX_ERROR_BYTES = 1_900_000;
const TRUNCATION_MARKER = '\n[Error message truncated]';

export function truncateErrorMessage(message: string | undefined): string | undefined {
	if (message === undefined || message.length * 3 <= MAX_ERROR_BYTES) {
		return message;
	}

	// Encode into a bounded buffer rather than allocating a copy of an arbitrarily large error.
	const encoder = new TextEncoder();
	const buffer = new Uint8Array(MAX_ERROR_BYTES);
	if (encoder.encodeInto(message, buffer).read === message.length) {
		return message;
	}

	// encodeInto never splits a Unicode code point; read counts UTF-16 code units.
	const markerBytes = encoder.encode(TRUNCATION_MARKER).byteLength;
	const { read } = encoder.encodeInto(message, buffer.subarray(0, MAX_ERROR_BYTES - markerBytes));
	return message.slice(0, read) + TRUNCATION_MARKER;
}

export function specTestWrites(
	d1: D1Database,
	runId: number,
	filename: string,
	tests: SpecFinishEvent['payload']['tests'],
) {
	const target = `SELECT id FROM "Spec" WHERE runId = ? AND filename = ?
		AND runId IN (SELECT id FROM "Run" WHERE id = ? AND ${openRun})`;
	const keys = [runId, filename, runId];
	const batch = [d1.prepare(`DELETE FROM "SpecTest" WHERE "specId" IN (${target})`).bind(...keys)];
	let offset = 0;

	for (const chunk of chunkTests(tests)) {
		batch.push(d1.prepare(`
			INSERT INTO "SpecTest" ("specId", "status", "duration", "message")
			SELECT spec.id, json_extract(value, '$.status'), COALESCE(json_extract(value, '$.duration'), 0),
				COALESCE(?, json_extract(value, '$.displayError'))
			FROM (${target}) AS spec CROSS JOIN json_each(?)
			ORDER BY key
		`).bind(chunk.displayError, ...keys, chunk.json));

		// Test IDs are assigned in input order. Match the rows created for this chunk
		// to the original arrays; the batch prevents any concurrent writes to this spec.
		const testRows = `
			WITH test_rows AS (
				SELECT id, ROW_NUMBER() OVER (ORDER BY id) - 1 AS position
				FROM (
					SELECT id FROM "SpecTest" WHERE "specId" IN (${target}) ORDER BY id LIMIT ? OFFSET ?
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
			`).bind(...keys, chunk.count, offset, chunk.json),
			d1.prepare(`${testRows}
				INSERT INTO "SpecTestAttempt" ("specTestId", "status", "message")
				SELECT test_rows.id,
					COALESCE(json_extract(attempt.value, '$.state'), json_extract(test.value, '$.status')),
					CASE WHEN json_extract(attempt.value, '$.state') = 'failed'
						THEN COALESCE(?, json_extract(test.value, '$.displayError')) END
				FROM test_rows
				JOIN json_each(?) AS test ON test.key = test_rows.position
				JOIN json_each(test.value, '$.attempts') AS attempt
				ORDER BY test_rows.position, attempt.key
			`).bind(...keys, chunk.count, offset, chunk.displayError, chunk.json),
		);
		offset += chunk.count;
	}

	return batch;
}

type TestChunk = {
	json: string;
	count: number;
	displayError: string | null;
};

function* chunkTests(tests: SpecFinishEvent['payload']['tests']): Iterable<TestChunk> {
	// Use UTF-8 byte counts to keep ordinary JSON parameters below D1's limit.
	const encoder = new TextEncoder();
	let bytes = 2;
	let chunk: string[] = [];

	for (const { title, status, duration, displayError: originalError, attempts } of tests) {
		const displayError = truncateErrorMessage(originalError);
		const json = JSON.stringify({ title, status, duration, displayError, attempts });
		const size = encoder.encode(json).byteLength + 1;

		if (chunk.length && bytes + size > MAX_CHUNK_BYTES) {
			yield { json: `[${chunk.join(',')}]`, count: chunk.length, displayError: null };
			chunk = [];
			bytes = 2;
		}

		if (displayError !== undefined && 2 + size > MAX_CHUNK_BYTES) {
			// An error can fit in a database row while JSON escaping makes it too large
			// for a SQL parameter. Bind the original error separately for this test.
			yield {
				json: JSON.stringify([{ title, status, duration, attempts }]),
				count: 1,
				displayError,
			};
			continue;
		}

		chunk.push(json);
		bytes += size;
	}

	if (chunk.length) {
		yield { json: `[${chunk.join(',')}]`, count: chunk.length, displayError: null };
	}
}
