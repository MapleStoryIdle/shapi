import type { Database } from 'bun:sqlite'
import { CapabilityUsageRecipeSchema, type CapabilityUsageRecipe } from '@hapi/protocol/schemas'

function normalize(value: string) {
    return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

function termsFor(value: string) {
    const terms: string[] = []
    for (const part of normalize(value).match(/[\p{Script=Han}]+|[\p{L}\p{N}_.-]+/gu) ?? []) {
        if (/^[\p{Script=Han}]+$/u.test(part)) {
            for (let index = 0; index + 1 < part.length; index += 1) terms.push(part.slice(index, index + 2))
        } else if (part.length >= 2) {
            terms.push(part)
        }
    }
    return terms.slice(0, 16)
}

function parseSelector(value: string | null) {
    if (!value) return undefined
    try {
        const parsed: unknown = JSON.parse(value)
        return CapabilityUsageRecipeSchema.shape.selector.parse(parsed)
    } catch {
        return undefined
    }
}

export class CapabilityUsageMemoryStore {
    constructor(private readonly db: Database) {
        db.exec(`CREATE TABLE IF NOT EXISTS capability_usage_memory (
            namespace TEXT NOT NULL, plugin_id TEXT NOT NULL, action_id TEXT NOT NULL,
            root TEXT NOT NULL, scenario TEXT NOT NULL, selector TEXT, credential_id TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(namespace, plugin_id, action_id, root, scenario)
        );
        CREATE INDEX IF NOT EXISTS capability_usage_memory_scope
            ON capability_usage_memory(namespace, root, plugin_id, action_id, updated_at);`)
        this.migrateLogRecipes()
    }

    private migrateLogRecipes() {
        if (!this.db.query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type='table' AND name='log_usage_recipes'`).get()) return
        const rows = this.db.query<{
            namespace: string; root: string; scenario: string; source: string; credential_id: string | null; updated_at: number
        }, []>(`SELECT namespace,root,scenario,source,credential_id,updated_at FROM log_usage_recipes`).all()
        for (const row of rows) {
            const recipe = CapabilityUsageRecipeSchema.safeParse({ pluginId: 'logs', actionId: 'search',
                scenario: row.scenario, root: row.root, selector: { source: row.source },
                ...(row.credential_id ? { credentialId: row.credential_id } : {}), updatedAt: row.updated_at })
            if (recipe.success) this.write(row.namespace, recipe.data)
        }
        this.db.exec('DROP TABLE log_usage_recipes')
    }

    private write(namespace: string, value: CapabilityUsageRecipe) {
        this.db.query(`INSERT INTO capability_usage_memory(namespace,plugin_id,action_id,root,scenario,selector,credential_id,updated_at)
            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(namespace,plugin_id,action_id,root,scenario) DO UPDATE SET
            selector=excluded.selector,credential_id=excluded.credential_id,updated_at=excluded.updated_at`).run(
            namespace, value.pluginId, value.actionId, value.root, value.scenario,
            value.selector ? JSON.stringify(value.selector) : null, value.credentialId ?? null, value.updatedAt)
    }

    search(namespace: string, root: string, pluginId: string, actionId: string, scenario: string): CapabilityUsageRecipe[] {
        const terms = termsFor(scenario)
        const rows = this.db.query<{
            plugin_id: string; action_id: string; scenario: string; root: string; selector: string | null; credential_id: string | null; updated_at: number
        }, [string, string, string, string]>(`SELECT plugin_id,action_id,scenario,root,selector,credential_id,updated_at
            FROM capability_usage_memory WHERE namespace=? AND root=? AND plugin_id=? AND action_id=?
            ORDER BY updated_at DESC LIMIT 32`).all(namespace, root, pluginId, actionId)
        const scored = rows.map(row => {
            const recipe = CapabilityUsageRecipeSchema.parse({ pluginId: row.plugin_id, actionId: row.action_id,
                scenario: row.scenario, root: row.root, selector: parseSelector(row.selector),
                ...(row.credential_id ? { credentialId: row.credential_id } : {}), updatedAt: row.updated_at })
            const value = normalize(recipe.scenario)
            return { recipe, score: terms.reduce((n, term) => n + (value.includes(term) ? 1 : 0), 0) }
        }).filter(row => !terms.length || row.score > 0)
        const best = scored.reduce((max, row) => Math.max(max, row.score), 0)
        return scored.filter(row => !terms.length || row.score === best)
            .sort((a, b) => b.recipe.updatedAt - a.recipe.updatedAt).slice(0, 8).map(row => row.recipe)
    }

    save(namespace: string, recipe: Omit<CapabilityUsageRecipe, 'updatedAt'>, now = Date.now()): CapabilityUsageRecipe {
        const value = CapabilityUsageRecipeSchema.parse({ ...recipe, scenario: normalize(recipe.scenario), updatedAt: now })
        this.write(namespace, value)
        return value
    }
}
