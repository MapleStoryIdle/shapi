import type { Database } from 'bun:sqlite'

// Retain the schema from migrations 44–45. No active session tracking.
export const BOSS_TASK_SCHEMA = `
    CREATE TABLE IF NOT EXISTS boss_tasks (
        namespace TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, session_id)
    );
    CREATE INDEX IF NOT EXISTS idx_boss_session ON boss_tasks(session_id);
`

export const BOSS_REVIEW_SCHEMA = `
    CREATE TABLE IF NOT EXISTS boss_rounds (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        namespace TEXT NOT NULL,
        round TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        stage TEXT NOT NULL DEFAULT 'pending',
        requirement TEXT NOT NULL DEFAULT '',
        start_seq INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS boss_reviews (
        session_id TEXT NOT NULL REFERENCES boss_rounds(session_id) ON DELETE CASCADE ON UPDATE CASCADE,
        revision INTEGER NOT NULL,
        snapshot TEXT NOT NULL,
        PRIMARY KEY(session_id, revision)
    );
`

// Session deletion cascades to archived reviews. Preserve them in the merge transaction.
export function preserveRetiredReviews(db: Database, namespace: string, from: string, to: string): void {
    db.query(`
        INSERT OR IGNORE INTO boss_tasks (namespace, session_id, created_at)
        SELECT b.namespace, s.id, b.created_at FROM boss_tasks b
        JOIN sessions s ON s.namespace = b.namespace AND s.id = ?
        WHERE b.namespace = ? AND b.session_id = ?
    `).run(to, namespace, from)
    const moved = db.query(`
        UPDATE OR IGNORE boss_rounds SET session_id = ? WHERE session_id = ? AND namespace = ?
    `).run(to, from, namespace)
    if (moved.changes) return

    // Both sessions may already have a history with the same revision numbers.
    db.query(`
        INSERT INTO boss_reviews (session_id, revision, snapshot)
        SELECT ?, r.revision + dest.last, json_set(r.snapshot, '$.revision', r.revision + dest.last)
        FROM boss_reviews r
        JOIN boss_rounds b ON b.session_id = r.session_id
        CROSS JOIN (SELECT COALESCE(MAX(revision), 0) AS last FROM boss_reviews WHERE session_id = ?) dest
        WHERE r.session_id = ? AND b.namespace = ?
    `).run(to, to, from, namespace)
}
