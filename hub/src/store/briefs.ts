import type { Database } from 'bun:sqlite'
import { BriefSettingsSchema, type BriefDay, type BriefSettings } from '@hapi/protocol/schemas'
import { keyOf, type ScopedViewer } from './viewerKey'

export type BriefOwner = ScopedViewer
type Reaction = { value: string; at: number }
export const BRIEF_SCHEMA = `
CREATE TABLE IF NOT EXISTS brief_users (
    owner TEXT PRIMARY KEY, settings TEXT NOT NULL, feedback TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS brief_days (
    owner TEXT NOT NULL, day TEXT NOT NULL, body TEXT NOT NULL,
    seen INTEGER NOT NULL DEFAULT 0, claimed INTEGER NOT NULL DEFAULT 0, attempted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner,day)
);`

export class BriefStore {
    constructor(private db: Database) {}

    users(): BriefOwner[] {
        return this.db.query<{ owner: string }, []>("SELECT owner FROM brief_users WHERE json_extract(settings,'$.enabled')=1").all()
            .map(row => {
                const [namespace, workspaceId, userId] = JSON.parse(row.owner) as [string, string, number]
                return { namespace, workspaceId, userId }
            })
    }

    prefs(o: BriefOwner) {
        const row = this.db.query<{ settings: string; feedback: string }, [string]>(
            'SELECT settings,feedback FROM brief_users WHERE owner=?').get(keyOf(o))
        const settings = BriefSettingsSchema.parse(row ? JSON.parse(row.settings) : {})
        if (!row) this.save(o, settings)
        const feedback: Record<string, Reaction> = row ? JSON.parse(row.feedback) : {}
        return { settings, feedback }
    }

    save(o: BriefOwner, settings: BriefSettings) {
        this.db.query(`INSERT INTO brief_users(owner,settings) VALUES(?,?)
            ON CONFLICT(owner) DO UPDATE SET settings=excluded.settings`).run(keyOf(o), JSON.stringify(settings))
    }

    react(o: BriefOwner, id: string, value: string, now: number) {
        const { feedback } = this.prefs(o)
        if (value === 'undo') delete feedback[id]
        else feedback[id] = { value, at: now }
        const recent = Object.entries(feedback).sort((a,b) => b[1].at - a[1].at).slice(0, 500)
        this.db.query('UPDATE brief_users SET feedback=? WHERE owner=?').run(JSON.stringify(Object.fromEntries(recent)), keyOf(o))
    }

    history(o: BriefOwner) {
        return this.db.query<{ day: string }, [string]>(
            'SELECT day FROM brief_days WHERE owner=? ORDER BY day DESC LIMIT 90').all(keyOf(o)).map(r => r.day)
    }

    read(o: BriefOwner, day: string) {
        const row = this.db.query<{ body: string; seen: number; claimed: number; attempted: number }, [string, string]>(
            'SELECT body,seen,claimed,attempted FROM brief_days WHERE owner=? AND day=?').get(keyOf(o), day)
        if (row) return { ...row, data: JSON.parse(row.body) as BriefDay }
        return undefined
    }

    write(o: BriefOwner, data: BriefDay) {
        this.db.query(`INSERT INTO brief_days(owner,day,body) VALUES(?,?,?)
            ON CONFLICT(owner,day) DO UPDATE SET body=excluded.body`).run(keyOf(o), data.day, JSON.stringify(data))
    }

    mark(o: BriefOwner, day: string, field: 'claimed' | 'seen' | 'attempted') {
        return this.db.query(`UPDATE brief_days SET ${field}=1 WHERE owner=? AND day=? AND ${field}=0`)
            .run(keyOf(o), day).changes === 1
    }

    prune(before: string) {
        this.db.query('DELETE FROM brief_days WHERE day<?').run(before)
    }
}
