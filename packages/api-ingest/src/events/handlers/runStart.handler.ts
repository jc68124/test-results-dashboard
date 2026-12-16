import { isRunStatusTerminal, RunStatusSchema, type RunStartEvent } from '@jc68124/test-results-dashboard-core';
import type { AppCtx } from '../../types';
import { attributeWrites, openRun, timestamp } from '../../services/runWrites.js';
import { runMetadataBindings } from './runMetadata.js';

export async function handleRunStart<TD1Binding extends string>(
	ctx: AppCtx<TD1Binding>,
	event: RunStartEvent
): Promise<void> {
	const { db, d1 } = ctx;
	const info = event.payload;
	const project = await db.project.findUnique({
		where: { publicId: info.projectId },
		select: { id: true },
	});
	if (!project) throw new Error(`Project not found: ${info.projectId}`);

	const run = await db.run.findUnique({
		where: { publicId: info.id },
		select: { projectId: true, status: true },
	});
	if (run && run.projectId !== project.id) throw new Error('Run belongs to a different project.');
	if (run && isRunStatusTerminal(RunStatusSchema.parse(run.status))) return;

	const now = timestamp();
	// Preserve the original start time and any dashboard rename on a retry.
	await d1.batch([
		d1.prepare(`
			INSERT INTO "Run" (publicId, projectId, name, branch, commitSha, commitMessage, machineId,
				shardId, "group", parallel, framework, frameworkVersion, browser, browserVersion, os,
				startedAt, lastActivityAt, createdAt, updatedAt)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(publicId) DO UPDATE SET status = 'running', endedAt = NULL,
				lastActivityAt = excluded.lastActivityAt, updatedAt = excluded.updatedAt
			WHERE projectId = excluded.projectId AND ${openRun}
		`).bind(info.id, project.id, ...runMetadataBindings(info),
			info.startedAt ? timestamp(info.startedAt) : now, now, now, now),
		...attributeWrites(d1, info.id, project.id, info.attributes),
	]);
}
