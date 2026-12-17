import type { Database } from 'bun:sqlite'
import {
    DEFAULT_JEV_CONTEXT_FILTER_SETTINGS,
    JevContextFilterPresetSchema,
    type JevContextFilterSettings
} from '@hapi/protocol/schemas'

export const JEV_CONTEXT_FILTER_SCHEMA = `CREATE TABLE IF NOT EXISTS jev_context_filter_settings (
    namespace TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    preset TEXT NOT NULL DEFAULT 'shadow',
    updated_at INTEGER NOT NULL
)`

/** Workspace-scoped preferences for Runner-local Jev output filtering. */
export class JevContextFilterStore {
    constructor(private readonly db: Database) {}

    get(namespace: string): JevContextFilterSettings {
        const row = this.db.query(
            'SELECT enabled, preset FROM jev_context_filter_settings WHERE namespace=?'
        ).get(namespace,) as { enabled: number; preset: string } | null
        if (!row) return { ...DEFAULT_JEV_CONTEXT_FILTER_SETTINGS }

        const preset = JevContextFilterPresetSchema.safeParse(row.preset)
        return {
            enabled: row.enabled === 1,
            preset: preset.success ? preset.data : DEFAULT_JEV_CONTEXT_FILTER_SETTINGS.preset
        }
    }

    set(namespace: string, settings: JevContextFilterSettings): JevContextFilterSettings {
        this.db.query(`
            INSERT INTO jev_context_filter_settings(namespace, enabled, preset, updated_at)
            VALUES(?,?,?,?)
            ON CONFLICT(namespace) DO UPDATE SET
                enabled=excluded.enabled,
                preset=excluded.preset,
                updated_at=excluded.updated_at
        `).run(namespace, settings.enabled ? 1 : 0, settings.preset, Date.now())
        return settings
    }
}
