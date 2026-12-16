import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

export function createDatabase(t) {
    const sql = new DatabaseSync(':memory:');
    t.after(() => sql.close());
    const migrations = new URL('../../db/src/migrations/', import.meta.url);
    for (const name of readdirSync(migrations).sort()) {
        if (/^\d/.test(name)) sql.exec(readFileSync(new URL(name + '/migration.sql', migrations), 'utf8'));
    }
    sql.exec(`
        INSERT INTO Project (id, publicId, name, updatedAt) VALUES (1, 'p', 'Project', CURRENT_TIMESTAMP);
        INSERT INTO Run (id, publicId, projectId, framework, frameworkVersion, browser, browserVersion, os, startedAt, updatedAt)
            VALUES (1, 'r', 1, 'cypress', '16', 'chrome', '1', 'linux', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    `);
    const d1 = {
        prepare(query) {
            return { bind(...args) {
                for (const value of args) {
                    if (typeof value === 'string') assert.ok(Buffer.byteLength(value) <= 2_000_000);
                }
                return () => sql.prepare(query).run(...args);
            } };
        },
        batch(statements) {
            sql.exec('BEGIN');
            try {
                const results = statements.map(statement => statement());
                sql.exec('COMMIT');
                return results;
            } catch (error) {
                sql.exec('ROLLBACK');
                throw error;
            }
        },
    };
    const db = {
        project: { findUnique: async () => ({ id: 1 }) },
        run: { findUnique: async ({ where }) => sql.prepare('SELECT id, projectId, status FROM Run WHERE publicId = ?').get(where.publicId) },
    };
    return { sql, ctx: { d1, db } };
}
