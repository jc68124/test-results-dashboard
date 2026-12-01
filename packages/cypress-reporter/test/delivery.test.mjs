import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CypressReporter } from '../dist/reporter.js';

const runId = '8236b544-26a0-481e-a29d-e1ca25fbafdd';
const projectId = 'fea91b93-9141-4da7-b30d-7eeed0682609';

function registerReporter() {
    const hooks = new Map();
    const reporter = new CypressReporter({
        endpoint: 'https://example.test/ingest/events',
        projectId,
        runId,
        collectGitMetadata: false,
    });
    reporter.register((name, callback) => hooks.set(name, callback), { projectRoot: '.' });
    return hooks;
}

const details = { system: { osName: 'Windows' }, cypressVersion: '16.1.1' };
const spec = {
    spec: { name: 'login.cy.ts' },
    stats: { tests: 1, passes: 1, failures: 0, pending: 0, skipped: 0 },
    tests: [{ title: ['login'], state: 'passed', attempts: [{ state: 'passed' }] }],
    screenshots: [],
};
const run = { runs: [spec] };

test('resends a missing start before reporting specs and closing the run', async (t) => {
    const events = [];
    t.mock.method(console, 'info', () => {});
    const warn = t.mock.method(console, 'warn', () => {});
    t.mock.method(globalThis, 'fetch', async (_url, request) => {
        const { event } = JSON.parse(request.body);
        events.push(event);
        if (events.length === 1) {
            throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
        }
        return new Response(null, { status: 200 });
    });

    const hooks = registerReporter();
    assert.equal(hooks.get('before:run')(details), undefined);
    assert.equal(hooks.get('after:spec')(spec.spec, spec), undefined);
    await hooks.get('after:run')(run);

    assert.deepEqual(events.map(({ type }) => type), ['run:start', 'run:start', 'spec:finish', 'run:finish']);
    assert.deepEqual(events[1], events[0]);
    assert.equal(events[0].payload.id, runId);
    assert.equal(events[2].payload.runId, runId);
    assert.equal(warn.mock.callCount(), 0);
});

test('reports rejected credentials without retrying or sending dependent events', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));

    const hooks = registerReporter();
    hooks.get('before:run')(details);
    hooks.get('after:spec')(spec.spec, spec);
    await hooks.get('after:run')(run);

    assert.equal(fetch.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /3 unsent events?.*HTTP 401/);
});

test('reports later specs and finishes the run when a spec payload is rejected', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const events = [];
    const rejected = { ...spec, spec: { name: 'oversized.cy.ts' } };

    t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
        const { event } = JSON.parse(body);
        const name = event.payload.spec?.name;
        events.push(name ?? event.type);
        return new Response(null, { status: name === rejected.spec.name ? 413 : 200 });
    });

    const hooks = registerReporter();
    hooks.get('before:run')(details);
    hooks.get('after:spec')(rejected.spec, rejected);
    hooks.get('after:spec')(spec.spec, spec);
    await hooks.get('after:run')({ runs: [rejected, spec] });

    assert.deepEqual(events, ['run:start', 'oversized.cy.ts', 'login.cy.ts', 'run:finish']);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /oversized\.cy\.ts.*HTTP 413/);
});

test('ends the final flush when the retry delay exceeds its budget', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const warn = t.mock.method(console, 'warn', () => {});
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
        new Response(null, { status: 429, headers: { 'retry-after': '60' } }),
    );

    const hooks = registerReporter();
    hooks.get('before:run')(details);
    const finish = hooks.get('after:run')(run);
    await new Promise(setImmediate);
    t.mock.timers.tick(30_000);
    await finish;

    assert.equal(fetch.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /2 unsent events?.*Final flush timed out.*HTTP 429/);
});

test('aborts an in-flight request at the final flush deadline', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const warn = t.mock.method(console, 'warn', () => {});
    let requestSignal;
    t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
        requestSignal = signal;
        await new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    });

    const hooks = registerReporter();
    hooks.get('before:run')(details);
    const finish = hooks.get('after:run')(run);
    t.mock.timers.tick(30_000);
    await finish;

    assert.equal(requestSignal.aborted, true);
    assert.match(warn.mock.calls[0].arguments[0], /2 unsent events?.*Final flush timed out/);
});
