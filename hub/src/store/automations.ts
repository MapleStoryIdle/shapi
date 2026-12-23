import type { Database } from 'bun:sqlite'
import { AutomationSchema, type Automation, type AutomationRun } from '@hapi/protocol/schemas'

export function activeRun(run?: AutomationRun) {
    return run && ['running', 'approval', 'waiting', 'retry'].includes(run.status) ? run : undefined
}

export class AutomationStore {
    constructor(private readonly db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS automations (
            namespace TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, wake INTEGER,
            PRIMARY KEY(namespace,id)
        );
        CREATE INDEX IF NOT EXISTS automation_learning ON automations(namespace)
            WHERE json_extract(data,'$.config.kind') IN ('prompts','growth');
        CREATE INDEX IF NOT EXISTS automation_due ON automations(wake) WHERE wake IS NOT NULL;`)
    }

    learningSummary(namespace: string) {
        // At most 50 jobs. Never return run text, prompts, or other task kinds.
        const rows = this.db.query<{ kind: 'prompts' | 'growth'; enabled: number; pending: number }, [string]>(`
            SELECT json_extract(data,'$.config.kind') kind, json_extract(data,'$.config.enabled') enabled,
                coalesce((SELECT sum(json_array_length(value,'$.proposals')) FROM json_each(data,'$.runs')),0) pending
            FROM automations WHERE namespace=? AND json_extract(data,'$.config.kind') IN ('prompts','growth')`).all(namespace)
        const summary = { prompts: 0, growth: 0, pending: 0 }
        for (const row of rows) {
            summary[row.kind] += row.enabled
            summary.pending += row.pending
        }
        return summary
    }

    list(namespace: string) {
        // Keep the polling response small. Full history is fetched on demand.
        const rows = this.db.query<{ data: string }, [string]>(`
            SELECT json_set(data,'$.runs',json(CASE WHEN json_array_length(data,'$.runs')=0 THEN json('[]')
                ELSE json_array(json_set(json_extract(data,'$.runs[0]'),'$.text','','$.proposals',json('[]'))) END)) AS data
            FROM automations WHERE namespace=? ORDER BY rowid DESC
        `).all(namespace)
        return rows.map(row => AutomationSchema.parse(JSON.parse(row.data)))
    }

    // Project only the public fields. Automations.save caps the workspace at 50.
    summaries(namespace: string, machine: string, sessionId: string) {
        return this.db.query<{
            id: string; name: string; enabled: number; nextAt: number | null; startAt: number | null; endAt: number | null; lastStatus: string | null; currentSession: number
            runCount: number; maxRuns: number | null; completedBy: string | null; onComplete: string; hasStopWhen: number
        }, [string, string, string]>(`
            SELECT id, json_extract(data,'$.config.name') AS name, json_extract(data,'$.config.enabled') AS enabled,
                json_extract(data,'$.nextAt') AS nextAt, json_extract(data,'$.config.startAt') AS startAt,
                json_extract(data,'$.config.endAt') AS endAt, json_extract(data,'$.runs[0].status') AS lastStatus,
                coalesce(json_extract(data,'$.runCount'),0) AS runCount, json_extract(data,'$.config.maxRuns') AS maxRuns,
                json_extract(data,'$.completedBy') AS completedBy, coalesce(json_extract(data,'$.config.onComplete'),'pause') AS onComplete,
                json_extract(data,'$.config.stopWhen') IS NOT NULL AS hasStopWhen,
                json_extract(data,'$.config.sourceSessionId')=? AS currentSession
            FROM automations WHERE namespace=? AND json_extract(data,'$.config.machineId')=?
            ORDER BY currentSession DESC, rowid DESC LIMIT 50
        `).all(sessionId, namespace, machine)
    }

    listForSession(namespace: string, sessionId: string) {
        // Include previous triggers even when the newest run was manual.
        const rows = this.db.query<{ data: string }, [string, string]>(`
            SELECT data FROM automations WHERE namespace=?
                AND json_extract(data,'$.config.sourceSessionId')=?
                AND json_extract(data,'$.config.kind')='session'
                AND json_extract(data,'$.config.newSession')=0
            ORDER BY rowid DESC
        `).all(namespace, sessionId)
        return rows.map(row => {
            const job = AutomationSchema.parse(JSON.parse(row.data))
            for (const run of job.runs) {
                run.text = ''
                run.proposals = []
            }
            return job
        })
    }

    get(namespace: string, id: string) {
        const row = this.db.query<{ data: string }, [string, string]>(
            'SELECT data FROM automations WHERE namespace=? AND id=?'
        ).get(namespace, id)
        return row ? AutomationSchema.parse(JSON.parse(row.data)) : undefined
    }

    write(namespace: string, job: Automation, now: number) {
        const active = activeRun(job.runs[0])
        const wake = active ? active.retryAt ?? now + 5000 : job.nextAt
        this.db.query(`INSERT INTO automations(namespace,id,data,wake) VALUES(?,?,?,?)
            ON CONFLICT(namespace,id) DO UPDATE SET data=excluded.data,wake=excluded.wake`)
            .run(namespace, job.id, JSON.stringify(AutomationSchema.parse(job)), wake)
    }

    snooze(namespace: string, id: string, now: number) {
        this.db.query('UPDATE automations SET wake=? WHERE namespace=? AND id=?').run(now + 5000, namespace, id)
    }

    remove(namespace: string, id: string) {
        this.db.query('DELETE FROM automations WHERE namespace=? AND id=?').run(namespace, id)
    }

    due(now: number) {
        return this.db.query<{ namespace: string; id: string }, [number]>(
            'SELECT namespace,id FROM automations WHERE wake<=? ORDER BY wake LIMIT 64'
        ).all(now)
    }

    atomic<T>(work: () => T) {
        return this.db.transaction(work).immediate()
    }
}
