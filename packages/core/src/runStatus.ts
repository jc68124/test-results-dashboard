import { z } from 'zod';

export const RunStatus = {
	Running: 'running',
	Finished: 'finished',
	Incomplete: 'incomplete',
	Failed: 'failed',
	TimedOut: 'timedOut',
	Interrupted: 'interrupted',
	Cancelled: 'cancelled',
} as const;

export type RunStatus = (typeof RunStatus)[keyof typeof RunStatus];

export const RunStatusSchema = z.enum(RunStatus);

export function isRunStatusTerminal(status: RunStatus): boolean {
	return status !== RunStatus.Running && status !== RunStatus.TimedOut;
}

export function canCancelRun(status: RunStatus): boolean {
	return status === RunStatus.Running || status === RunStatus.TimedOut;
}

export const isRunClosedToIngestion = isRunStatusTerminal;

export function isSuccessfulRun(status: string, stats: { passed: number; failed: number }): boolean {
	return status === RunStatus.Finished && stats.passed > 0 && stats.failed === 0;
}
