import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { replaceSpecTests } from '../dist/services/specTests.js';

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
            VALUES (1, 1, 'login.cy.ts', 3, 1, 2, 0, 0, 100, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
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
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
