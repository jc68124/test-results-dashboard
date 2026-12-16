'use client';

import { getProjectRun } from '@/lib/api/runs';
import type { RunWithStats } from '@jc68124/test-results-dashboard-api-types';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

type RunContextValue = {
	run: RunWithStats;
	refreshRun: (manual?: boolean) => Promise<void>;
	specRefreshVersion: number;
	refreshing: boolean;
	setRun: (run: RunWithStats) => void;
};

const RunContext = createContext<RunContextValue | undefined>(undefined);

type RunProviderProps = {
	projectId: string;
	runId: string;
	initialRun: RunWithStats;
	children: ReactNode;
};

export function RunProvider({ projectId, runId, initialRun, children }: RunProviderProps) {
	const [run, setRun] = useState<RunWithStats>(initialRun);
	const [refreshing, setRefreshing] = useState(false);
	const [specRefreshVersion, setSpecRefreshVersion] = useState(0);
	const refreshPromiseRef = useRef<Promise<void> | null>(null);

	const refreshRun = useCallback((manual = false) => {
		// A manual retry must also re-fetch specs when the timestamp is unchanged.
		if (manual) setSpecRefreshVersion(version => version + 1);

		if (refreshPromiseRef.current) {
			return refreshPromiseRef.current;
		}

		setRefreshing(true);

		const refreshPromise = getProjectRun(projectId, runId)
			.then((response) => {
				setRun(response.data);
			})
			.finally(() => {
				refreshPromiseRef.current = null;
				setRefreshing(false);
			});

		refreshPromiseRef.current = refreshPromise;

		return refreshPromise;
	}, [projectId, runId]);

	const value = useMemo(
		() => ({
			run,
			refreshRun,
			specRefreshVersion,
			refreshing,
			setRun,
		}),
		[run, refreshRun, refreshing, specRefreshVersion]
	);

	return <RunContext.Provider value={value}>{children}</RunContext.Provider>;
}

export function useRun(): RunContextValue {
	const context = useContext(RunContext);

	if (!context) {
		throw new Error('useRun must be used within a RunProvider');
	}

	return context;
}
