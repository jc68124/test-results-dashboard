import { DeliveryQueue } from './deliveryQueue.js';
import { resolveGitMetadata } from './gitMetadata.js';
import { mapAfterRun, mapAfterSpec, mapBeforeRun } from './mapper.js';
import type { CypressAfterRunResult, CypressReporterOptions } from './types.js';
import { createRunId } from './utils.js';

export class CypressReporter {
    private readonly options: CypressReporterOptions;
    private readonly runId: string;

    constructor(options: CypressReporterOptions) {
        this.options = {
            collectGitMetadata: true,
            sendRunStart: true,
            sendSpecs: true,
            sendRunFinish: true,
            ...options,
        };

        this.runId = options.runId ?? createRunId();
    }

    register(on: Cypress.PluginEvents, config: Cypress.PluginConfigOptions): void {
        const options = this.options.collectGitMetadata
            ? { ...this.options, ...resolveGitMetadata(config.projectRoot, this.options) }
            : this.options;
        const queue = new DeliveryQueue(options, this.runId);

        on('before:run', (details: Cypress.BeforeRunDetails) => {
            if (options.sendRunStart) {
                queue.enqueue(mapBeforeRun(this.runId, options, details));
            }
        });

        on('after:spec', (_spec, result: CypressCommandLine.RunResult) => {
            if (options.sendSpecs && result) {
                queue.enqueue(mapAfterSpec(this.runId, options, result));
            }
        });

        on('after:run', async (result: CypressAfterRunResult) => {
            if (options.sendRunFinish && result) {
                queue.enqueue(mapAfterRun(this.runId, options, result));
            }

            await queue.finish();
        });
    }
}
