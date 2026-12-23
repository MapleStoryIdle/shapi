import type { Database } from 'bun:sqlite'
import { learningDay, type LearningUsage, type PredictionFeedback } from '@hapi/protocol/schemas'

const HOUR = 3_600_000
const DAY = 24 * HOUR
export { learningDay }
export const learningDue = (now: number) => (now + 8 * HOUR) % DAY >= 3 * HOUR

export type Viewer = { workspaceId: string; userId: number }
const owner = 'namespace=? AND workspace=? AND uid=?'
const identity = (ns: string, v: Viewer): [string, string, number] => [ns, v.workspaceId, v.userId]

// Historical usage and deletion only. Never read profile contents for prediction.
export class PredictionLearningStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS prediction_learning (
                namespace TEXT NOT NULL, workspace TEXT NOT NULL, uid INTEGER NOT NULL,
                generation TEXT NOT NULL, day INTEGER NOT NULL DEFAULT -1, data TEXT NOT NULL DEFAULT '{}',
                PRIMARY KEY(namespace, workspace, uid)
            );
            CREATE TABLE IF NOT EXISTS prediction_learning_usage (
                namespace TEXT NOT NULL, workspace TEXT NOT NULL, uid INTEGER NOT NULL,
                day INTEGER NOT NULL, samples INTEGER NOT NULL, model INTEGER NOT NULL DEFAULT 0,
                tokens INTEGER, input INTEGER, output INTEGER,
                PRIMARY KEY(namespace, workspace, uid, day)
            );
        `)
    }

    usage(ns: string, viewer: Viewer, now = Date.now()): LearningUsage[] | undefined {
        const today = learningDay(now)
        type Daily = { day: number; samples: number; model: number; tokens: number | null; input: number | null; output: number | null }
        const records = this.db.query<Daily, [string, string, number, number, number]>(
            'SELECT day,samples,model,tokens,input,output FROM prediction_learning_usage WHERE ' + owner
            + ' AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 7').all(...identity(ns, viewer), today - 6, today)
        if (!records.length) return undefined
        return records.map(row => ({
            date: new Date(row.day * DAY).toISOString().slice(0, 10), samples: row.samples, model: !!row.model,
            usage: row.tokens === null ? undefined : {
                total: row.tokens, input: row.input ?? undefined, output: row.output ?? undefined
            }
        }))
    }

    feedback(ns: string, viewer: Viewer, input: PredictionFeedback) {
        if (input.action !== 'forget') return false
        const args = identity(ns, viewer)
        if (input.project) {
            if (!/^[a-f0-9]{64}$/.test(input.project)) return false
            this.db.query('UPDATE prediction_learning SET data=json_remove(data,?) WHERE ' + owner)
                .run('$."' + input.project + '"', ...args)
        } else {
            this.db.query('DELETE FROM prediction_learning WHERE ' + owner).run(...args)
        }
        return true
    }
}
