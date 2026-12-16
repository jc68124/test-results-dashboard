import assert from 'node:assert/strict';
import { createDatabase } from './database.mjs';
import { test } from 'node:test';
import { truncateErrorMessage } from '../dist/services/specTests.js';
import { handleSpecFinish } from '../dist/events/handlers/specFinish.handler.js';

test('replayed specs replace tests and keep titles and attempts associated across batches', async (t) => {
    const { sql: db, ctx } = createDatabase(t);

    // Two large messages force the titles and attempts to be attached across JSON chunks.
    const message = 'é'.repeat(280_000);
    const escapedMessage = '\\'.repeat(1_050_000);
    const oversizedMessage = '😀'.repeat(525_000);
    const tests = [
        {
            title: ['Login', 'signs in'],
            status: 'passed',
            duration: 60,
            displayError: message,
            attempts: [{ state: 'failed' }, { state: 'passed' }],
        },
        {
            title: ['Login', 'records a large error'],
            status: 'failed',
            displayError: escapedMessage,
            attempts: [{ state: 'failed' }],
        },
        {
            title: ['Login', 'records an oversized error'],
            status: 'failed',
            displayError: oversizedMessage,
            attempts: [{ state: 'failed' }],
        },
        {
            title: ['Login', 'rejects invalid user'],
            status: 'failed',
            displayError: message,
            attempts: [{ state: 'failed' }],
        },
    ];

    const event = { payload: { runId: 'r', projectId: 'p', tests, spec: {
        name: 'login.cy.ts', tests: 4, passes: 1, failures: 3, pending: 0, skipped: 0,
        startedAt: '2026-12-01T12:00:00Z', endedAt: '2026-12-01T12:00:01Z',
    } } };
    await handleSpecFinish(ctx, event);
    await handleSpecFinish(ctx, event);

    const rows = db.prepare(`
        SELECT t.status, t.duration, title.value AS name, a.status AS attempt, a.message IS NOT NULL AS hasError
        FROM "SpecTest" t
        JOIN "SpecTestTitlePart" title ON title."specTestId" = t.id AND title.position = 1
        JOIN "SpecTestAttempt" a ON a."specTestId" = t.id
        ORDER BY t.id, a.id
    `).all().map((row) => Object.values(row));
    assert.deepEqual(rows, [
        ['passed', 60, 'signs in', 'failed', 1],
        ['passed', 60, 'signs in', 'passed', 0],
        ['failed', 0, 'records a large error', 'failed', 1],
        ['failed', 0, 'records an oversized error', 'failed', 1],
        ['failed', 0, 'rejects invalid user', 'failed', 1],
    ]);
    const largeError = db.prepare(`
        SELECT t.message AS testError, a.message AS attemptError
        FROM "SpecTest" t
        JOIN "SpecTestTitlePart" title ON title."specTestId" = t.id AND title.position = 1
        JOIN "SpecTestAttempt" a ON a."specTestId" = t.id
        WHERE title.value = 'records a large error'
    `).get();
    assert.ok(largeError.testError === escapedMessage, 'test error is preserved');
    assert.ok(largeError.attemptError === escapedMessage, 'attempt error is preserved');
    const oversizedError = db.prepare(`
        SELECT t.message AS testError, a.message AS attemptError
        FROM "SpecTest" t
        JOIN "SpecTestTitlePart" title ON title."specTestId" = t.id AND title.position = 1
        JOIN "SpecTestAttempt" a ON a."specTestId" = t.id
        WHERE title.value = 'records an oversized error'
    `).get();
    assert.ok(oversizedError.testError === truncateErrorMessage(oversizedMessage));
    assert.ok(oversizedError.attemptError === oversizedError.testError);
    assert.ok(Buffer.byteLength(oversizedError.testError) <= 1_900_000);
    assert.match(oversizedError.testError.slice(-40), /\[Error message truncated\]$/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

const marker = '\n[Error message truncated]';
const errorLimit = 1_900_000;

test('preserves errors within the byte limit and truncates without splitting Unicode', () => {
    assert.equal(truncateErrorMessage(undefined), undefined);
    assert.equal(truncateErrorMessage(''), '');
    assert.equal(truncateErrorMessage('ordinary error'), 'ordinary error');
    const exactLimit = 'é'.repeat(errorLimit / 2);
    assert.ok(truncateErrorMessage(exactLimit) === exactLimit);
    const ascii = 'a'.repeat(errorLimit + 1);
    assert.ok(truncateErrorMessage(ascii) === 'a'.repeat(errorLimit - Buffer.byteLength(marker)) + marker);

    const budget = errorLimit - Buffer.byteLength(marker);
    const prefix = 'a'.repeat(budget - 1);
    const oversized = prefix + '😀'.repeat(30_000);
    const truncated = truncateErrorMessage(oversized);
    assert.ok(truncated === prefix + marker, 'a partial emoji must not be retained');
    assert.equal(Buffer.byteLength(truncated), budget - 1 + Buffer.byteLength(marker));
    assert.ok(truncateErrorMessage(truncated) === truncated, 'truncation is idempotent');
});

test('limits the spec summary error on both create and update before writing test rows', async (t) => {
    const oversized = 'é'.repeat(1_050_000);
    const expected = 'é'.repeat(Math.floor((errorLimit - Buffer.byteLength(marker)) / 2)) + marker;
    const { sql, ctx } = createDatabase(t);
    const event = {
        type: 'spec:finish',
        payload: {
            runId: 'r', projectId: 'p',
            spec: {
                name: 'oversized.cy.ts', tests: 1, passes: 0, failures: 1, pending: 0, skipped: 0,
                startedAt: '2026-12-01T12:00:00Z', endedAt: '2026-12-01T12:00:01Z',
            },
            tests: [{ title: ['oversized'], status: 'failed', displayError: oversized, attempts: [{ state: 'failed' }] }],
        },
    };
    for (let delivery = 0; delivery < 2; delivery++) {
        await handleSpecFinish(ctx, event);
        assert.ok(sql.prepare('SELECT message FROM Spec').get().message === expected);
    }
    assert.ok(event.payload.tests[0].displayError === oversized, 'source event is not mutated');
});

test('a failed replacement preserves the previous summary, message and details until retry', async t => {
    const { sql, ctx } = createDatabase(t);
    const payload = {
        runId: 'r', projectId: 'p',
        spec: { name: 'one', tests: 1, passes: 0, failures: 1, pending: 0, skipped: 0,
            startedAt: '2026-12-01T12:00:00Z', endedAt: '2026-12-01T12:00:01Z' },
        tests: [{ title: ['one'], status: 'failed', displayError: 'old error' }],
    };
    await handleSpecFinish(ctx, { payload });
    sql.exec("CREATE TRIGGER fault BEFORE INSERT ON SpecTest BEGIN SELECT RAISE(ABORT, 'fault'); END");
    const replay = { payload: {
        ...payload, spec: { ...payload.spec, passes: 1, failures: 0 }, tests: [{ title: ['one'], status: 'passed' }],
    } };
    const read = () => Object.values(sql.prepare('SELECT s.status, s.message, t.status AS result FROM Spec s JOIN SpecTest t ON t.specId = s.id').get());
    await assert.rejects(handleSpecFinish(ctx, replay), /fault/);
    assert.deepEqual(read(), ['failed', 'old error', 'failed']);
    sql.exec('DROP TRIGGER fault');
    await handleSpecFinish(ctx, replay);
    assert.deepEqual(read(), ['passed', null, 'passed']);
    sql.exec("UPDATE Run SET status = 'cancelled'");
    ctx.db.run.findUnique = async () => ({ id: 1, status: 'running' });
    await handleSpecFinish(ctx, { payload });
    assert.deepEqual(read(), ['passed', null, 'passed']);
});
