import { setTimeout as delay } from 'node:timers/promises';
import type { DashboardEvent } from '@jc68124/test-results-dashboard-core';
import { DeliveryHttpError, postEvent } from './http.js';
import type { CypressReporterOptions } from './types.js';

const REQUEST_TIMEOUT_MS = 10_000;
const FINAL_FLUSH_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 10_000;

export class DeliveryQueue {
    private readonly events: DashboardEvent[] = [];
    private readonly controller = new AbortController();
    private delivery?: Promise<void>;
    private blocked = false;
    private lastFailure?: string;

    constructor(
        private readonly options: CypressReporterOptions,
        private readonly runId: string,
    ) {}

    enqueue(event: DashboardEvent): void {
        this.events.push(event);
        this.startDelivery();
    }

    async finish(): Promise<void> {
        this.startDelivery();
        const timeout = setTimeout(() => this.controller.abort(), FINAL_FLUSH_TIMEOUT_MS);

        try {
            while (this.delivery) {
                await this.delivery;
            }
        } finally {
            clearTimeout(timeout);
            this.controller.abort();
            if (this.events.length) {
                const reason = this.blocked
                    ? this.lastFailure
                    : `Final flush timed out${this.lastFailure ? ` (last error: ${this.lastFailure})` : ''}`;
                console.warn(
                    `[cypress-reporter] Run ${this.runId}: ${this.events.length} unsent event(s). ${reason}.`,
                );
                this.events.length = 0;
            }
        }
    }

    private startDelivery(): void {
        if (this.delivery || this.blocked || this.controller.signal.aborted || !this.events.length) {
            return;
        }

        this.delivery = this.deliver().finally(() => {
            this.delivery = undefined;
            this.startDelivery();
        });
    }

    private async deliver(): Promise<void> {
        const { signal } = this.controller;
        let backoffMs = 500;

        while (this.events.length && !signal.aborted) {
            const event = this.events[0];

            try {
                await postEvent(this.options, event, AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]));
                this.events.shift();
                backoffMs = 500;
            } catch (error) {
                if (signal.aborted) {
                    return;
                }

                if (event.type === 'spec:finish' && isSpecRejection(error)) {
                    const { relative, name } = event.payload.spec;
                    console.warn(
                        `[cypress-reporter] Run ${this.runId}: spec ${JSON.stringify(relative ?? name)} was not reported. ${error.message}.`,
                    );
                    this.events.shift();
                    this.lastFailure = undefined;
                    backoffMs = 500;
                    continue;
                }

                const wasHealthy = !this.lastFailure;
                this.lastFailure = `${event.type}: ${describeFailure(error)}`;

                if (!isRetryable(error)) {
                    this.blocked = true;
                    return;
                }

                if (wasHealthy && this.options.debug) {
                    console.warn(`[cypress-reporter] Run ${this.runId}: ${this.lastFailure}; will retry.`);
                }

                const retryAfterMs = error instanceof DeliveryHttpError ? error.retryAfterMs : 0;
                try {
                    await delay(Math.max(backoffMs, retryAfterMs), undefined, { signal });
                } catch {
                    // The final flush deadline cancelled this wait.
                    return;
                }
                backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
            }
        }

        if (!this.events.length && this.lastFailure) {
            console.info(`[cypress-reporter] Run ${this.runId}: delivery recovered; queued events saved.`);
            this.lastFailure = undefined;
        }
    }
}

function isSpecRejection(error: unknown): error is DeliveryHttpError {
    // These responses reject the payload itself. Credential or endpoint errors still block the run.
    return error instanceof DeliveryHttpError && [400, 413, 422].includes(error.status);
}

function isRetryable(error: unknown): boolean {
    if (error instanceof DeliveryHttpError) {
        return error.status === 408 || error.status === 429 || error.status >= 500;
    }

    return error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');
}

function describeFailure(error: unknown): string {
    if (!(error instanceof Error)) {
        return 'Unknown delivery error';
    }

    const cause = error.cause;
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
    const message = error instanceof TypeError ? 'Network request failed' : error.message;
    return typeof code === 'string' ? `${message} (${code})` : message;
}
