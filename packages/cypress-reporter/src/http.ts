import type { DashboardEvent } from '@jc68124/test-results-dashboard-core';
import type { CypressReporterOptions } from './types.js';

export class DeliveryHttpError extends Error {
    constructor(
        readonly status: number,
        readonly retryAfterMs: number,
    ) {
        super(`Ingestion API returned HTTP ${status}`);
    }
}

export async function postEvent(
    options: CypressReporterOptions,
    event: DashboardEvent,
    signal: AbortSignal,
): Promise<void> {
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...options.headers,
    };

    if (options.token) {
        headers.authorization = `Bearer ${options.token}`;
    }

    const response = await fetch(options.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ event }),
        signal,
    });

    // The status is enough to decide delivery; there's no need to wait for the body.
    void response.body?.cancel().catch(() => {});

    if (!response.ok) {
        throw new DeliveryHttpError(response.status, parseRetryAfter(response.headers.get('retry-after')));
    }
}

function parseRetryAfter(value: string | null): number {
    if (!value) {
        return 0;
    }

    const ms = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
    // Node clamps values above the timer range to 1 ms.
    return Number.isFinite(ms) ? Math.max(0, Math.min(ms, 2_147_483_647)) : 0;
}
