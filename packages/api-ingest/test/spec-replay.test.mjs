import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { replaceSpecTests, truncateErrorMessage } from '../dist/services/specTests.js';
import { handleSpecFinish } from '../dist/events/handlers/specFinish.handler.js';

test('replayed specs replace tests and keep titles and attempts associated across batches', async (t) => {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());

    const migrations = new URL('../../db/src/migrations/', import.meta.url);
    const directories = readdirSync(migrations, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of directories) {
        db.exec(readFileSync(new URL(`${entry.name}/migration.sql`, migrations), 'utf8'));
    }
    db.exec(`
        INSERT INTO "Project" ("id", "publicId", "name", "updatedAt") VALUES (1, 'p', 'Project', CURRENT_TIMESTAMP);
        INSERT INTO "Run" ("id", "publicId", "projectId", "framework", "frameworkVersion", "browser", "browserVersion", "os", "startedAt", "updatedAt")
            VALUES (1, 'r', 1, 'cypress', '16', 'chrome', '1', 'linux', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO "Spec" ("id", "runId", "filename", "tests", "passed", "failed", "pending", "skipped", "duration", "startedAt", "endedAt")
            VALUES (1, 1, 'login.cy.ts', 4, 1, 3, 0, 0, 100, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);

    const d1 = {
        prepare(sql) {
            return {
                bind(...values) {
                    // SQLite itself permits parameters larger than the deployed D1 limit.
                    for (const value of values) {
                        if (typeof value === 'string') {
                            assert.ok(Buffer.byteLength(value) <= 2_000_000, 'D1 string limit exceeded');
                        }
                    }
                    return () => db.prepare(sql).run(...values);
                },
            };
        },
        async batch(statements) {
            db.exec('BEGIN');
            try {
                for (const statement of statements) statement();
                db.exec('COMMIT');
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        },
    };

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

    await replaceSpecTests(d1, 1, tests);
    await replaceSpecTests(d1, 1, tests);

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

test('limits the spec summary error on both create and update before writing test rows', async () => {
    const oversized = 'é'.repeat(1_050_000);
    const expected = 'é'.repeat(Math.floor((errorLimit - Buffer.byteLength(marker)) / 2)) + marker;
    let upserts = 0;
    let batches = 0;
    const ctx = {
        db: {
            run: {
                findUnique: async () => ({ id: 1, status: 'running' }),
                updateMany: async () => ({ count: 1 }),
            },
            spec: {
                upsert: async ({ create, update }) => {
                    assert.ok(create.message === expected, 'create message is truncated');
                    assert.ok(update.message === expected, 'update message is truncated');
                    upserts++;
                    return { id: 1 };
                },
            },
        },
        d1: {
            prepare: () => ({ bind: (...values) => {
                for (const value of values) {
                    if (typeof value === 'string') assert.ok(Buffer.byteLength(value) <= 2_000_000);
                }
                return {};
            } }),
            batch: async () => { batches++; },
        },
    };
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
    await handleSpecFinish(ctx, event);
    await handleSpecFinish(ctx, event);
    assert.equal(upserts, 2);
    assert.equal(batches, 2);
    assert.ok(event.payload.tests[0].displayError === oversized, 'source event is not mutated');
});
