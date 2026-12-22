import type { Database } from 'bun:sqlite'
import { PredictionPrefetchSchema, type PredictionPrefetch } from '@hapi/protocol/schemas'

// Only explicit opt-ins and generation preferences are durable. Neither
// conversation text nor generated drafts belong in this table.
export class PredictionPreferenceStore {
    constructor(private readonly db: Database) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS prediction_preferences (
                namespace TEXT NOT NULL, user_id INTEGER NOT NULL, options TEXT NOT NULL,
                PRIMARY KEY (namespace, user_id)
            )
        `)
    }

    set(namespace: string, options: PredictionPrefetch) {
        if (!options.enabled) {
            this.db.query('DELETE FROM prediction_preferences WHERE namespace=? AND user_id=?').run(namespace, options.userId)
            return
        }
        this.db.query(`INSERT INTO prediction_preferences(namespace,user_id,options) VALUES (?,?,?)
            ON CONFLICT(namespace,user_id) DO UPDATE SET options=excluded.options WHERE options<>excluded.options`)
            .run(namespace, options.userId, JSON.stringify(options))
    }

    list(namespace: string): PredictionPrefetch[] {
        const rows = this.db.query<{ options: string; user_id: number }, [string]>(
            'SELECT user_id, options FROM prediction_preferences WHERE namespace=? AND json_valid(options)'
        ).all(namespace)
        return rows.flatMap(row => {
            const parsed = PredictionPrefetchSchema.safeParse(JSON.parse(row.options))
            return parsed.success && parsed.data.enabled && parsed.data.userId === row.user_id ? [parsed.data] : []
        })
    }
}
