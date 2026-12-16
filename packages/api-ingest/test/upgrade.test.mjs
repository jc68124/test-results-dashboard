import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

test('populated D1 upgrade preserves nested results with foreign keys enforced', t => {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.exec('PRAGMA foreign_keys = ON');
    const root = new URL('../../db/src/migrations/', import.meta.url);
    const steps = readdirSync(root).filter(name => /^\d/.test(name)).sort();
    const apply = url => db.exec('BEGIN;\n' + readFileSync(url, 'utf8') + '\nCOMMIT;');
    const activity = steps.indexOf('20260819085928_create_run_last_activity');
    assert.ok(activity > 0);
    for (const name of steps.slice(0, activity)) apply(new URL(name + '/migration.sql', root));

    db.exec(`
        INSERT INTO Project (id, publicId, name, updatedAt) VALUES (1, 'p', 'Project', CURRENT_TIMESTAMP);
        INSERT INTO Run (id, publicId, projectId, framework, frameworkVersion, browser, browserVersion, os, startedAt, updatedAt)
            VALUES (7, 'r', 1, 'cypress', '16', 'chrome', '1', 'linux', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO Spec (id, runId, filename, tests, passed, failed, pending, skipped, duration, startedAt, endedAt)
            VALUES (8, 7, 'a', 1, 0, 1, 0, 0, 12, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
        INSERT INTO SpecTest (id, specId, status, title, duration) VALUES (9, 8, 'failed', 'checkout', 12);
        INSERT INTO SpecTestAttempt (specTestId, status, message) VALUES (9, 'failed', 'first'), (9, 'failed', 'second');
    `);
    apply(new URL('../../upgrades/last-activity-populated.sql', root));
    for (const name of steps.slice(activity + 1)) apply(new URL(name + '/migration.sql', root));

    const rows = db.prepare(`
        SELECT r.id, s.filename, t.duration, p.value, a.message, r.failureMessage
        FROM Run r JOIN Spec s ON s.runId = r.id JOIN SpecTest t ON t.specId = s.id
        JOIN SpecTestTitlePart p ON p.specTestId = t.id JOIN SpecTestAttempt a ON a.specTestId = t.id
        WHERE r.lastActivityAt = r.updatedAt ORDER BY a.id
    `).all();
    assert.deepEqual(rows.map(Object.values), [
        [7, 'a', 12, 'checkout', 'first', null],
        [7, 'a', 12, 'checkout', 'second', null],
    ]);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.exec('DELETE FROM Run WHERE id = 7');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM SpecTestAttempt').get().n, 0);
});
