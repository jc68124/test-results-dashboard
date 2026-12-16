import {
	isRunStatusTerminal,
	RunStatus,
	RunStatusSchema,
	type RunFinishEvent,
	type SpecInfo,
} from '@jc68124/test-results-dashboard-core';
import type { AppCtx } from '../../types';
import { attributeWrites, openRun, timestamp } from '../../services/runWrites.js';

export async function handleRunFinish<TD1Binding extends string>(
	ctx: AppCtx<TD1Binding>,
	event: RunFinishEvent
): Promise<void> {
	const { db, d1 } = ctx;
	const run = await db.run.findUnique({
		where: { publicId: event.payload.runId, project: { publicId: event.payload.projectId } },
		select: { id: true, status: true },
	});

	if (!run) throw new Error(`Run not found: ${event.payload.runId}`);
	if (isRunStatusTerminal(RunStatusSchema.parse(run.status))) return;

	if ('message' in event.payload) {
		const now = new Date();
		await db.run.updateMany({
			where: { id: run.id, status: { in: [RunStatus.Running, RunStatus.TimedOut] } },
			data: { status: RunStatus.Failed, endedAt: now, lastActivityAt: now },
		});
		return;
	}

	const { run: info, specs } = event.payload;
	const now = timestamp();

	// The finish event is the last chance to recover counts for rejected specs.
	// All writes recheck the status inside the batch in case cancellation won the race.
	await d1.batch([
		...summaryWrites(d1, run.id, specs),
		...attributeWrites(d1, run.id, info.attributes),
		d1.prepare(`
			UPDATE "Run" SET
				status = CASE WHEN (SELECT COUNT(*) FROM "Spec" WHERE runId = ?) <> ?
					OR EXISTS (SELECT 1 FROM "Spec" WHERE runId = ? AND status = 'incomplete')
					THEN 'incomplete' ELSE 'finished' END,
				name = COALESCE(name, ?), branch = COALESCE(?, branch),
				commitSha = COALESCE(?, commitSha), commitMessage = COALESCE(?, commitMessage),
				machineId = COALESCE(?, machineId), shardId = COALESCE(?, shardId),
				"group" = COALESCE(?, "group"), parallel = COALESCE(?, parallel),
				framework = ?, frameworkVersion = ?, browser = ?, browserVersion = ?, os = ?,
				startedAt = COALESCE(?, startedAt), endedAt = ?, lastActivityAt = ?, updatedAt = ?
			WHERE id = ? AND ${openRun}
		`).bind(
			run.id, specs.length, run.id, info.name ?? null, info.branch ?? null,
			info.commitSha ?? null, info.commitMessage ?? null, info.machineId ?? null,
			info.shardId ?? null, info.group ?? null, info.parallel == null ? null : Number(info.parallel),
			info.runner, info.runnerVersion ?? 'unknown', info.browserName ?? 'unknown',
			info.browserVersion ?? 'unknown', [info.osName, info.osVersion].filter(Boolean).join(' ') || 'unknown',
			info.startedAt ? timestamp(info.startedAt) : null, info.endedAt ? timestamp(info.endedAt) : now,
			now, now, run.id,
		),
	]);
}

function summaryWrites(d1: D1Database, runId: number, specs: SpecInfo[]) {
	const statements: D1PreparedStatement[] = [];
	// Omit screenshots and absolute paths. Bound the number of summaries per JSON parameter.
	for (let offset = 0; offset < specs.length; offset += 100) {
		const rows = specs.slice(offset, offset + 100).map((spec) => [
			spec.relative ?? spec.name, spec.tests, spec.passes, spec.failures, spec.pending,
			spec.skipped, spec.duration ?? 0, timestamp(spec.startedAt), timestamp(spec.endedAt),
		]);

		// Preserve the original evidence on disagreement, but flag it as incomplete.
		statements.push(d1.prepare(`
			INSERT INTO "Spec" (runId, filename, tests, passed, failed, pending, skipped, duration, startedAt, endedAt, status)
			SELECT ?, value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4,
				value ->> 5, value ->> 6, value ->> 7, value ->> 8, 'incomplete'
			FROM json_each(?) WHERE EXISTS (SELECT 1 FROM "Run" WHERE id = ? AND ${openRun})
			ON CONFLICT(runId, filename) DO UPDATE SET status = 'incomplete'
			WHERE tests <> excluded.tests OR passed <> excluded.passed OR failed <> excluded.failed
				OR pending <> excluded.pending OR skipped <> excluded.skipped
		`).bind(runId, JSON.stringify(rows), runId));
	}
	return statements;
}
