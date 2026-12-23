import type { Database } from 'bun:sqlite'
import { EventRuleConfigSchema, type EventRule, type EventRuleConfig, type RuleRun } from '@hapi/protocol/schemas'

export class RuleError extends Error {}

export const successRetention = 7 * 86400_000
export const retention = 30 * 86400_000
const expiry = `at + CASE WHEN status IN ('failed','uncertain','unconfigured') THEN ${retention} ELSE ${successRetention} END`

export const RULE_SCHEMA = `
    CREATE TABLE IF NOT EXISTS event_rules (
        id TEXT PRIMARY KEY, ns TEXT NOT NULL, version INTEGER NOT NULL, enabled INTEGER NOT NULL,
        event TEXT NOT NULL, target TEXT NOT NULL, nodeKey TEXT, hasResult INTEGER NOT NULL, config TEXT NOT NULL, title TEXT NOT NULL,
        machineId TEXT NOT NULL, path TEXT NOT NULL, since INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS rule_match ON event_rules(ns, enabled, event, target);
    CREATE INDEX IF NOT EXISTS rule_active ON event_rules(enabled) WHERE enabled=1;
    CREATE TABLE IF NOT EXISTS rule_runs (
        id INTEGER PRIMARY KEY, ns TEXT NOT NULL, ruleId TEXT NOT NULL, version INTEGER NOT NULL,
        taskId TEXT NOT NULL, attempt TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 1, output TEXT, sessionId TEXT, pushId TEXT,
        UNIQUE(ruleId, attempt)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS rule_ai_attempt ON rule_runs(ns, attempt) WHERE sessionId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS rule_ai_budget ON rule_runs(ns, at DESC)
        WHERE sessionId IS NOT NULL AND status IN ('sending','done','failed','uncertain');
    CREATE INDEX IF NOT EXISTS rule_history ON rule_runs(ns, ruleId, id DESC);
    CREATE INDEX IF NOT EXISTS rule_window ON rule_runs(ruleId, version, at DESC) WHERE status <> 'merged';
    CREATE INDEX IF NOT EXISTS rule_pending ON rule_runs(id) WHERE status='queued';
    CREATE INDEX IF NOT EXISTS rule_sending ON rule_runs(id) WHERE status='sending';
    CREATE INDEX IF NOT EXISTS rule_due ON rule_runs(${expiry});
`

export function migrateRuleHistory(db: Database) {
    db.transaction(() => {
        const rules = db.query<{ name: string }, []>('PRAGMA table_info(event_rules)').all()
        if (rules.length && !rules.some(c => c.name === 'since')) {
            db.exec('ALTER TABLE event_rules ADD COLUMN since INTEGER NOT NULL DEFAULT 0')
        }
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(rule_runs)').all()
        if (columns.length && !columns.some(c => c.name === 'hits')) {
            db.exec(`
                ALTER TABLE rule_runs ADD COLUMN hits INTEGER NOT NULL DEFAULT 1;
                ALTER TABLE rule_runs ADD COLUMN output TEXT;
                ALTER TABLE rule_runs ADD COLUMN sessionId TEXT;
                ALTER TABLE rule_runs ADD COLUMN pushId TEXT;
                DROP INDEX IF EXISTS rule_expiry;
                WITH grouped AS MATERIALIZED (
                    SELECT id, status, max(CASE WHEN status <> 'merged' THEN id END) OVER (
                        PARTITION BY ruleId, version ORDER BY id
                    ) AS parent FROM rule_runs
                ), totals AS (SELECT parent, count(*) AS hits FROM grouped GROUP BY parent)
                UPDATE rule_runs SET hits=totals.hits FROM totals WHERE id=totals.parent;
                DELETE FROM rule_runs WHERE status='merged';
                DELETE FROM rule_runs WHERE id IN (
                    SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY ruleId ORDER BY id DESC) AS n FROM rule_runs)
                    WHERE n>100
                );
            `)
        }
        db.exec(RULE_SCHEMA)
    }).immediate()
}

export function migrateEventRules(db: Database) {
    db.transaction(() => {
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(work_tasks)').all()
        if (columns.length && !columns.some(c => c.name === 'rule_project')) {
            db.exec('ALTER TABLE work_tasks ADD COLUMN rule_project TEXT')
        }
        db.exec(RULE_SCHEMA)
    }).immediate()
}

type Candidate = { id: string; nodeKey: string; event: EventRuleConfig['event']; source: string; project: string; hasResult: number; at: number; attempt: string }
type RuleRow = Omit<EventRule, 'config'> & { config: string }
const candidate = `SELECT id, node_key AS nodeKey, 'task.' || state AS event,
    coalesce(source_session_id, session_id) AS source, rule_project AS project,
    length(trim(coalesce(result,''))) > 0 AS hasResult, updated_at AS at, local_id AS attempt FROM work_tasks`
const eligible = `rule_project IS NOT NULL AND state IN ('completed','failed','uncertain')
    AND (state <> 'completed' OR acceptance IS NULL OR (
        project_binding IS NOT NULL AND json_extract(review, '$.decision') IS 'accepted'
    ))`
const fields = 'id, ruleId, version, taskId, event, at, status, hits, sessionId, pushId'
const windowMs = 300_000

export function projectKey(machineId: string, path: string) {
    return new Bun.CryptoHasher('sha256').update(JSON.stringify([machineId, path])).digest('base64url')
}

function target(rule: EventRule) {
    return rule.config.scope.kind === 'session' ? 's:' + rule.config.scope.sourceSessionId : 'p:' + projectKey(rule.machineId, rule.path)
}

function match(rule: EventRule, task: Candidate) {
    const { scope, event, conditions } = rule.config
    if (scope.kind === 'session' ? scope.sourceSessionId !== task.source : projectKey(rule.machineId, rule.path) !== task.project) return 'scope'
    if (event !== task.event) return 'event'
    if (conditions.nodeKey && conditions.nodeKey !== task.nodeKey) return 'nodeKey'
    if (conditions.hasResult && !task.hasResult) return 'hasResult'
    return 'match'
}

function decode(row: RuleRow): EventRule {
    return { ...row, config: EventRuleConfigSchema.parse(JSON.parse(row.config)) }
}

export class EventRuleStore {
    onQueued?: () => void
    private active: boolean
    constructor(private readonly db: Database) {
        this.active = this.hasEnabled()
    }

    private hasEnabled() {
        return !!this.db.query('SELECT 1 FROM event_rules WHERE enabled=1 LIMIT 1').get()
    }

    list(ns: string) {
        return this.db.query<RuleRow, [string]>(`SELECT id,version,config,title,machineId,path FROM event_rules
            WHERE ns=? ORDER BY rowid DESC LIMIT 50`).all(ns).map(decode)
    }

    get(ns: string, id: string) {
        const row = this.db.query<RuleRow, [string, string]>(`SELECT id,version,config,title,machineId,path FROM event_rules
            WHERE ns=? AND id=?`).get(ns, id)
        if (!row) throw new RuleError('missing')
        return decode(row)
    }

    save(ns: string, rule: EventRule) {
        const { config: c, id, version, title, machineId, path } = rule
        const key = target(rule)
        this.db.transaction(() => {
            const others = this.list(ns).filter(r => r.id !== id)
            if (others.length >= 50 || (c.enabled && others.filter(r => r.config.enabled).length >= 20)) throw new RuleError('limit')
            if (c.enabled && others.some(r => r.config.enabled && r.config.event === c.event && r.config.action.kind === c.action.kind && target(r) === key
                && r.config.conditions.nodeKey === c.conditions.nodeKey && r.config.conditions.hasResult === c.conditions.hasResult)) {
                throw new RuleError('duplicate')
            }
            this.db.query(`INSERT INTO event_rules (ns,id,version,enabled,event,target,nodeKey,hasResult,config,title,machineId,path,since)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,
                enabled=excluded.enabled,event=excluded.event,target=excluded.target,config=excluded.config,
                nodeKey=excluded.nodeKey,hasResult=excluded.hasResult,
                title=excluded.title,machineId=excluded.machineId,path=excluded.path,since=excluded.since WHERE event_rules.ns=excluded.ns`)
                .run(ns, id, version, Number(c.enabled), c.event, key, c.conditions.nodeKey ?? null,
                    Number(c.conditions.hasResult), JSON.stringify(c), title, machineId, path, Date.now())
        }).immediate()
        this.active = c.enabled || this.hasEnabled()
    }

    remove(ns: string, id: string) {
        if (!this.db.query('DELETE FROM event_rules WHERE ns=? AND id=?').run(ns, id).changes) throw new RuleError('missing')
        this.active = this.hasEnabled()
    }

    samples(ns: string, sessionId?: string) {
        return this.db.query<Pick<Candidate, 'id' | 'nodeKey' | 'event' | 'at'>, [string, string | null, string | null]>(`
            SELECT id,node_key AS nodeKey,'task.' || state AS event,updated_at AS at
            FROM (SELECT id,node_key,state,updated_at,rule_project,source_session_id,session_id,acceptance,review,project_binding
                  FROM work_tasks WHERE namespace=? ORDER BY created_at DESC LIMIT 100)
            WHERE ${eligible} AND (? IS NULL OR coalesce(source_session_id, session_id)=?)
            ORDER BY at DESC LIMIT 30`).all(ns, sessionId ?? null, sessionId ?? null)
    }

    private candidate(ns: string, taskId: string) {
        return this.db.query<Candidate, [string, string]>(`${candidate} WHERE namespace=? AND id=? AND ${eligible}`).get(ns, taskId)
    }

    private matches(ns: string, task: Candidate) {
        return this.db.query<{ id: string; version: number; kind: EventRuleConfig['action']['kind'] },
            [string, string, string, string, string, number, string, number]>(`
            SELECT id,version,json_extract(config,'$.action.kind') AS kind FROM event_rules
            WHERE ns=? AND enabled=1 AND event=? AND target IN (?,?)
                AND (nodeKey IS NULL OR nodeKey=?) AND hasResult<=? AND (? <> 'pipeline.failed' OR since<=?)
            ORDER BY target DESC, id LIMIT 20`)
            .all(ns, task.event, 's:' + task.source, 'p:' + task.project, task.nodeKey, task.hasResult, task.event, task.at)
    }

    hasPipelineRules(ns?: string) {
        if (!this.active) return false
        return ns ? !!this.db.query("SELECT 1 FROM event_rules WHERE ns=? AND enabled=1 AND event='pipeline.failed' LIMIT 1").get(ns)
            : !!this.db.query("SELECT 1 FROM event_rules WHERE enabled=1 AND event='pipeline.failed' LIMIT 1").get()
    }

    watches(ns: string, session: string, project: string, pushedAt: number) {
        return this.active && !!this.db.query(`SELECT 1 FROM event_rules WHERE ns=? AND enabled=1 AND event='pipeline.failed'
            AND target IN (?,?) AND since<=? LIMIT 1`).get(ns, 's:' + session, 'p:' + project, pushedAt)
    }

    pipelineFailed(ns: string, source: string, project: string, pushedAt: number, pushId: string, attempt: string) {
        const task: Candidate = { id: '', source, project, at: pushedAt, event: 'pipeline.failed', nodeKey: '', hasResult: 0, attempt }
        const rule = this.matches(ns, task)[0]
        if (rule && this.db.transaction(() => this.enqueue(ns, rule, { ...task, at: Date.now() }, pushId)).immediate()) {
            this.onQueued?.()
        }
    }

    preview(ns: string, rule: EventRule, taskId?: string) {
        const task = taskId ? this.candidate(ns, taskId) : {
            id: '', source: rule.config.scope.sourceSessionId, project: projectKey(rule.machineId, rule.path),
            event: rule.config.event, nodeKey: rule.config.conditions.nodeKey ?? 'build', hasResult: 1, at: 0, attempt: ''
        }
        if (!task) throw new RuleError('missing')
        return { reason: match(rule, task), overlaps: this.list(ns).filter(r => r.config.enabled && r.id !== rule.id && match(r, task) === 'match').map(r => r.config.name) }
    }

    // Same transaction as the conditional terminal write. No network or session enumeration.
    capture(ns: string, taskId: string, finish: () => boolean) {
        if (!this.active || !this.db.query('SELECT 1 FROM event_rules WHERE ns=? AND enabled=1 LIMIT 1').get(ns)) return finish()
        let queued = false
        const changed = this.db.transaction(() => {
            if (!finish()) return false
            const task = this.candidate(ns, taskId)
            if (!task) return true
            for (const rule of this.matches(ns, task)) {
                if (this.enqueue(ns, rule, task)) queued = true
            }
            return true
        }).immediate()
        if (queued) this.onQueued?.()
        return changed
    }

    private enqueue(ns: string, rule: { id: string; version: number; kind: string }, task: Candidate, pushId?: string) {
        const ai = rule.kind !== 'notify'
        // Terminal writes are compare-and-set. A new attempt in the same window
        // touches only the counter, never the indexes or the original receipt.
        const recent = !ai && this.db.query<{ id: number }, [string, number, number]>(`
            SELECT id FROM rule_runs WHERE ruleId=? AND version=? AND status <> 'merged'
                AND at>? ORDER BY at DESC LIMIT 1`).get(rule.id, rule.version, task.at - windowMs)
        if (recent) {
            this.db.query('UPDATE rule_runs SET hits=hits+1 WHERE id=?').run(recent.id)
            return false
        }
        const inserted = this.db.query(`INSERT INTO rule_runs (ns,ruleId,version,taskId,attempt,event,at,status,sessionId,pushId)
            VALUES (?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT DO NOTHING`)
            .run(ns, rule.id, rule.version, task.id, task.attempt, task.event, task.at, ai ? task.source : null, pushId ?? null)
        if (!inserted.changes) return false
        // One row over the cap at most. Never evict a delivery already in flight.
        this.db.query(`DELETE FROM rule_runs WHERE id=(
            SELECT id FROM rule_runs WHERE ns=? AND ruleId=? AND status<>'sending' ORDER BY id LIMIT 1
        ) AND EXISTS (SELECT 1 FROM rule_runs WHERE ns=? AND ruleId=? LIMIT 1 OFFSET 100)`).run(ns, rule.id, ns, rule.id)
        return true
    }

    latest(ns: string) {
        return this.db.query<RuleRun, [string]>(`SELECT ${fields} FROM rule_runs WHERE id IN (
            SELECT (SELECT h.id FROM rule_runs h WHERE h.ns=r.ns AND h.ruleId=r.id ORDER BY h.id DESC LIMIT 1)
            FROM event_rules r WHERE r.ns=?
        )`).all(ns)
    }

    history(ns: string, ruleId: string, before = Number.MAX_SAFE_INTEGER) {
        return this.db.query<RuleRun, [string, string, number]>(`SELECT ${fields},output FROM rule_runs
            WHERE ns=? AND ruleId=? AND id<? ORDER BY id DESC LIMIT 50`).all(ns, ruleId, before)
    }

    recover() {
        this.db.exec("UPDATE rule_runs SET status='uncertain' WHERE status='sending'")
    }

    claim(now: number, allowAI = true) {
        const row = this.db.query<RuleRun & { ns: string; attempt: string }, []>(`SELECT ${fields},ns,attempt FROM rule_runs
            WHERE status='queued' ${allowAI ? '' : 'AND sessionId IS NULL'} ORDER BY id LIMIT 1`).get()
        if (!row) return
        const current = this.db.query<{ locale: EventRuleConfig['locale'] }, [string, string, number]>(`
            SELECT json_extract(config,'$.locale') AS locale FROM event_rules WHERE ns=? AND id=? AND version=? AND enabled=1`)
            .get(row.ns, row.ruleId, row.version)
        // A burst of distinct events must not spend unbounded model quota.
        const limited = row.sessionId && this.db.query(`SELECT 1 FROM rule_runs
            WHERE ns=? AND at>? AND sessionId IS NOT NULL AND status IN ('sending','done','failed','uncertain')
            ORDER BY at DESC LIMIT 1 OFFSET 9`).get(row.ns, now - windowMs)
        const valid = current && !limited && row.at > now - windowMs
        const claimed = this.db.query("UPDATE rule_runs SET status=? WHERE id=? AND status='queued'")
            .run(valid ? 'sending' : 'skipped', row.id)
        return claimed.changes && valid ? { ...row, locale: current.locale } : null
    }

    current(ns: string, id: string, version: number) {
        return !!this.db.query('SELECT 1 FROM event_rules WHERE ns=? AND id=? AND version=? AND enabled=1').get(ns, id, version)
    }

    reviewTarget(ns: string, id: string, attempt: string) {
        return this.db.query<{ session: string; project: string; seq: number; prompt: string }, [string, string, string]>(`
            SELECT session_id AS session, rule_project AS project, ack_seq AS seq, prompt FROM work_tasks
            WHERE namespace=? AND id=? AND local_id=? AND state='completed' AND ack_seq IS NOT NULL AND rule_project IS NOT NULL
        `).get(ns, id, attempt)
    }

    *reviewMessages(ns: string, session: string, seq: number) {
        const rows = this.db.query<{ content: string | null }, [string, string, number]>(`
            SELECT CASE WHEN length(CAST(m.content AS BLOB)) <= 131072 THEN m.content END AS content
            FROM messages m JOIN sessions s ON s.id=m.session_id
            WHERE s.namespace=? AND m.session_id=? AND m.seq>? ORDER BY m.seq LIMIT 250`)
        let bytes = 0
        for (const row of rows.iterate(ns, session, seq)) {
            if (!row.content || (bytes += row.content.length) > 524288) return
            yield JSON.parse(row.content) as unknown
        }
    }

    settle(id: number, status: 'attempted' | 'failed' | 'unconfigured' | 'done' | 'empty' | 'skipped', output?: string) {
        this.db.query("UPDATE rule_runs SET status=?, output=? WHERE id=? AND status='sending'").run(status, output ?? null, id)
    }

    prune(now: number) {
        this.db.query(`DELETE FROM rule_runs WHERE id IN (SELECT id FROM rule_runs WHERE ${expiry}<=?
            AND status NOT IN ('queued','sending') ORDER BY ${expiry} LIMIT 100)`).run(now)
        return this.db.query<{ due: number }, []>(`SELECT ${expiry} AS due FROM rule_runs ORDER BY ${expiry} LIMIT 1`).get()?.due
    }
}
