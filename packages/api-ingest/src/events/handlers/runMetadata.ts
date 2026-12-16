import type { RunInfo } from '@jc68124/test-results-dashboard-core';

// Bind these fields in the same order in both run lifecycle statements.
export function runMetadataBindings(info: RunInfo) {
	return [
		info.name ?? null, info.branch ?? null, info.commitSha ?? null, info.commitMessage ?? null,
		info.machineId ?? null, info.shardId ?? null, info.group ?? null,
		info.parallel == null ? null : Number(info.parallel),
		info.runner, info.runnerVersion ?? 'unknown', info.browserName ?? 'unknown',
		info.browserVersion ?? 'unknown', [info.osName, info.osVersion].filter(Boolean).join(' ') || 'unknown',
	];
}
