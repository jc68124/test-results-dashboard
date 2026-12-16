import { IngestEventSuccessResponseSchema, type DashboardEvent } from '@jc68124/test-results-dashboard-core';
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

    if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new DeliveryHttpError(response.status, parseRetryAfter(response.headers.get('retry-after')));
    }

    // A proxy login page can return 200 without ever reaching ingestion.
    const invalidAck = 'Missing ingestion acknowledgement. Check the endpoint and gateway access';
    if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
        void response.body?.cancel().catch(() => {});
        throw new Error(invalidAck);
    }

    try {
        const body: unknown = await response.json();
        if (!IngestEventSuccessResponseSchema.safeParse(body).success) {
            throw new Error(invalidAck);
        }
    } catch (error) {
        // Avoid logging a response body that could contain sensitive information.
        if (error instanceof SyntaxError) throw new Error(invalidAck);
        throw error;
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
