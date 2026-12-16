import {
	isRunStatusTerminal,
	RunStatusSchema,
	type SpecFinishEvent,
} from '@jc68124/test-results-dashboard-core';
import type { AppCtx } from '../../types';
import { specTestWrites, truncateErrorMessage } from '../../services/specTests.js';
import { openRun, timestamp } from '../../services/runWrites.js';

export async function handleSpecFinish<TD1Binding extends string>(
	ctx: AppCtx<TD1Binding>,
	event: SpecFinishEvent,
): Promise<void> {
	const { db, d1 } = ctx;
	const { runId, projectId, spec, tests } = event.payload;
	const run = await db.run.findUnique({
		where: { publicId: runId, project: { publicId: projectId } },
		select: { id: true, status: true },
	});

	if (!run) throw new Error(`Run not found: ${runId}`);
	if (isRunStatusTerminal(RunStatusSchema.parse(run.status))) return;

	const filename = spec.relative ?? spec.name;
	const message = truncateErrorMessage(tests.find(test => test.displayError)?.displayError);
	const status = spec.failures > 0 ? 'failed' : spec.pending > 0 || spec.skipped > 0 ? 'partial' : 'passed';
	const now = timestamp();

	// D1 serializes the batch. Every statement resolves its target inside it,
	// so cancellation or completion after the initial read also prevents writes.
	await d1.batch([
		d1.prepare(`
			INSERT INTO "Spec" (runId, filename, tests, passed, failed, pending, skipped,
				duration, startedAt, endedAt, status, message)
			SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM "Run" WHERE id = ? AND ${openRun}
			ON CONFLICT(runId, filename) DO UPDATE SET
				tests = excluded.tests, passed = excluded.passed, failed = excluded.failed,
				pending = excluded.pending, skipped = excluded.skipped, duration = excluded.duration,
				startedAt = excluded.startedAt, endedAt = excluded.endedAt,
				status = excluded.status, message = excluded.message
		`).bind(filename, spec.tests, spec.passes, spec.failures, spec.pending, spec.skipped,
			spec.duration ?? 0, timestamp(spec.startedAt), timestamp(spec.endedAt), status, message ?? null, run.id),
		...specTestWrites(d1, run.id, filename, tests),
		d1.prepare(`UPDATE "Run" SET status = 'running', endedAt = NULL, lastActivityAt = ?, updatedAt = ?
			WHERE id = ? AND ${openRun}`).bind(now, now, run.id),
	]);
}
