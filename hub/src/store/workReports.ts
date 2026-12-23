import type { Database } from 'bun:sqlite'
import { WorkScheduleSchema, type WorkSchedule, type WorkReportStatus } from '@hapi/protocol/schemas'

// One opt-in schedule and at most one retained report per workspace.
export const WORK_REPORT_SCHEMA = `
    CREATE TABLE IF NOT EXISTS work_reports (
        namespace TEXT PRIMARY KEY, settings TEXT NOT NULL,
        day TEXT, status TEXT, text TEXT
    );
`

type Row = { namespace: string; settings: string } & Omit<WorkReportStatus, 'schedule'>

export class WorkReportStore {
    constructor(private readonly db: Database) {}

    get(namespace: string): WorkReportStatus {
        const row = this.db.query<Row, [string]>('SELECT * FROM work_reports WHERE namespace=?').get(namespace)
        return {
            schedule: row ? WorkScheduleSchema.nullable().parse(JSON.parse(row.settings)) : null,
            day: row?.day ?? null, status: row?.status ?? null, text: row?.text ?? null
        }
    }

    set(namespace: string, schedule: WorkSchedule | null) {
        if (schedule) {
            this.db.query(`INSERT INTO work_reports (namespace, settings) VALUES (?, ?)
                ON CONFLICT(namespace) DO UPDATE SET settings=excluded.settings`).run(namespace, JSON.stringify(schedule))
        } else {
            // Erase schedule and content, but retain the once-per-day receipt.
            this.db.query(`UPDATE work_reports SET settings='null', text=NULL,
                status=CASE WHEN status='running' THEN 'failed' ELSE NULL END WHERE namespace=?`).run(namespace)
        }
        return this.get(namespace)
    }

    schedules() {
        return this.db.query<Pick<Row, 'namespace' | 'day' | 'settings'>, []>(
            "SELECT namespace, day, settings FROM work_reports WHERE settings!='null'"
        ).all().map(row => ({ ...row, schedule: WorkScheduleSchema.parse(JSON.parse(row.settings)) }))
    }

    recover() {
        this.db.exec("UPDATE work_reports SET status='failed' WHERE status='running'")
    }

    claim(namespace: string, day: string) {
        return this.db.query(`UPDATE work_reports SET day=?, status='running', text=NULL
            WHERE namespace=? AND (day IS NULL OR day < ?)`).run(day, namespace, day).changes === 1
    }

    complete(namespace: string, day: string, status: 'empty' | 'failed' | 'ready', text: string | null = null) {
        this.db.query(`UPDATE work_reports SET status=?, text=?
            WHERE namespace=? AND day=? AND status='running'`).run(status, text, namespace, day)
    }
}
