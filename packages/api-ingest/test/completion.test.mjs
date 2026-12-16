import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSuccessfulRun } from '@jc68124/test-results-dashboard-core';
import { handleRunFinish } from '../dist/events/handlers/runFinish.handler.js';
import { handleSpecFinish } from '../dist/events/handlers/specFinish.handler.js';
import { createDatabase } from './database.mjs';

const time = '2026-12-01T12:00:00Z';
const passed = { name: 'a', startedAt: time, endedAt: time, tests: 1, passes: 1, failures: 0, pending: 0, skipped: 0 };
const failed = { ...passed, name: 'b', passes: 0, failures: 1 };
const finish = (specs, attributes) => ({
    type: 'run:finish',
    payload: { projectId: 'p', runId: 'r', run: { runner: 'cypress', attributes }, specs },
});

function seedPassed(sql) {
    sql.exec(`INSERT INTO Spec (runId, filename, tests, passed, failed, pending, skipped, duration, startedAt, endedAt, status)
        VALUES (1, 'a', 1, 1, 0, 0, 0, 20, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'passed')`);
}

test('recover a rejected failing spec and protect results against late deliveries', async t => {
    const { sql, ctx } = createDatabase(t);
    seedPassed(sql);
    await handleRunFinish(ctx, finish([passed, failed]));
    assert.equal(sql.prepare('SELECT status FROM Run').get().status, 'incomplete');
    assert.deepEqual(sql.prepare('SELECT filename, failed, status FROM Spec ORDER BY filename').all().map(Object.values),
        [['a', 0, 'passed'], ['b', 1, 'incomplete']]);
    await handleRunFinish(ctx, finish([passed]));
    await handleSpecFinish(ctx, { payload: { runId: 'r', projectId: 'p', spec: passed, tests: [] } });
    assert.equal(sql.prepare('SELECT SUM(failed) AS failures FROM Spec').get().failures, 1);
});

test('a matching report finishes, a conflicting or extra spec prevents success', async t => {
    for (const [specs, expected] of [[[passed], 'finished'], [[{ ...failed, name: 'a' }], 'incomplete'], [[], 'incomplete']]) {
        const { sql, ctx } = createDatabase(t);
        seedPassed(sql);
        await handleRunFinish(ctx, finish(specs));
        assert.equal(sql.prepare('SELECT status FROM Run').get().status, expected);
        await handleSpecFinish(ctx, { payload: { runId: 'r', projectId: 'p', spec: failed, tests: [] } });
        assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM Spec').get().n, 1);
    }
});

test('a failed attribute write rolls back the finish and allows a retry', async t => {
    const { sql, ctx } = createDatabase(t);
    const event = finish([failed], [{ key: 'env', value: 'dev' }]);
    sql.exec(`INSERT INTO RunAttribute (runId, key, value, position) VALUES (1, 'env', 'old', 0);
        CREATE TRIGGER fail BEFORE INSERT ON RunAttribute BEGIN SELECT RAISE(ABORT, 'fault'); END;`);
    await assert.rejects(handleRunFinish(ctx, event), /fault/);
    assert.equal(sql.prepare('SELECT status FROM Run').get().status, 'running');
    assert.equal(sql.prepare('SELECT value FROM RunAttribute').get().value, 'old');
    assert.equal(sql.prepare('SELECT count(*) AS n FROM Spec').get().n, 0);
    sql.exec('DROP TRIGGER fail');
    await handleRunFinish(ctx, event);
    assert.equal(sql.prepare('SELECT value FROM RunAttribute').get().value, 'dev');
});

test('success requires at least one pass, no failure and a complete report', () => {
    assert.equal(isSuccessfulRun('finished', { passed: 0, failed: 0, pending: 1, skipped: 2 }), false);
    assert.equal(isSuccessfulRun('finished', { passed: 1, failed: 0 }), true);
    assert.equal(isSuccessfulRun('incomplete', { passed: 1, failed: 0 }), false);
    assert.equal(isSuccessfulRun('finished', { passed: 1, failed: 1 }), false);
});

test('a failed run start rolls back completely, retry creates exactly one run with attributes', async t => {
    const { handleRunStart } = await import('../dist/events/handlers/runStart.handler.js');
    const { sql, ctx } = createDatabase(t);
    const event = { payload: { id: 'build-812', runner: 'cypress', projectId: 'p', attributes: [{ key: 'env', value: 'dev' }] } };
    sql.exec("CREATE TRIGGER fault BEFORE INSERT ON RunAttribute BEGIN SELECT RAISE(ABORT, 'fault'); END");
    await assert.rejects(handleRunStart(ctx, event), /fault/);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM Run WHERE publicId = 'build-812'").get().n, 0);
    sql.exec('DROP TRIGGER fault');
    await handleRunStart(ctx, event);
    await handleRunStart(ctx, event);
    assert.deepEqual(sql.prepare("SELECT value FROM RunAttribute JOIN Run ON Run.id = runId WHERE publicId = 'build-812'").all().map(Object.values), [['dev']]);
});

test('custom run IDs work as a single URL segment', async () => {
    const { RunIdSchema } = await import('@jc68124/test-results-dashboard-core');
    for (const id of ['build-812', 'ci_07.1', crypto.randomUUID()]) assert.equal(RunIdSchema.parse(id), id);
    for (const id of ['', '..', 'a/b', 'a?b', 'a#b', '%2F']) assert.equal(RunIdSchema.safeParse(id).success, false);
});

test('runner startup failures retain bounded diagnostics and guard terminal runs', async t => {
    const { ctx } = createDatabase(t);
    let update;
    ctx.db.run.updateMany = async args => { update = args; };
    await handleRunFinish(ctx, { payload: { runId: 'r', projectId: 'p', message: 'No specs found'.padEnd(6000) } });
    assert.equal(update.data.status, 'failed');
    assert.equal(update.data.failureMessage.length, 4096);
    assert.equal(update.data.failureMessage.trim(), 'No specs found');
    assert.deepEqual(update.where.status.in, ['running', 'timedOut']);
});
