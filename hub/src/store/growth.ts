import { createHash } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import type { GrowthAction, GrowthDay, GrowthItem, GrowthView } from '@hapi/protocol/schemas'
import { keyOf, type ScopedViewer } from './viewerKey'

const day = 86_400_000
const digest = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const calendar = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10)
type State = {
    enabled: boolean
    since: number
    items: (GrowthItem & { fingerprint: string })[]
    events: string[]
    days: GrowthDay[]
}
const initial = (): State => ({ enabled: false, since: 0, items: [], events: [], days: [] })

// One bounded row per opted-in viewer. No raw transcript, command output,
// credentials or background model jobs. Reports are incremented with decisions.
export class GrowthStore {
    constructor(private db: Database) {
        db.exec('CREATE TABLE IF NOT EXISTS project_growth (owner TEXT PRIMARY KEY, body TEXT NOT NULL)')
    }

    private read(owner: ScopedViewer): State {
        const row = this.db.query<{ body: string }, [string]>('SELECT body FROM project_growth WHERE owner=?').get(keyOf(owner))
        return row ? JSON.parse(row.body) as State : initial()
    }

    view(owner: ScopedViewer, activeOnly = false, now = Date.now()): GrowthView {
        const state = this.read(owner)
        return {
            enabled: state.enabled,
            items: state.items.filter(item => !activeOnly || (state.enabled && item.state === 'active'))
                .map(({ fingerprint: _, ...item }) => item),
            days: activeOnly ? [] : state.days.filter(d => d.date >= calendar(now - 29 * day))
        }
    }

    apply(owner: ScopedViewer, action: GrowthAction, now = Date.now()): boolean {
        return this.db.transaction(() => {
            const state = this.read(owner)
            const today = calendar(now)
            const report = () => {
                let entry = state.days.find(d => d.date === today)
                if (!entry) {
                    entry = { date: today, added: 0, approved: 0, ignored: 0, quotes: 0 }
                    state.days = [entry, ...state.days.filter(d => d.date >= calendar(now - 29 * day))].slice(0, 30)
                }
                return entry
            }
            if (action.action === 'clear') {
                // A still-open tab must not repopulate the erased history.
                Object.assign(state, initial(), { since: now })
            } else if (action.action === 'enable') {
                if (state.enabled && !action.enabled) state.since = now
                if (action.enabled && state.since) state.since = now
                state.enabled = action.enabled
            } else if (action.action === 'observe') {
                if (!state.enabled) return false
                const { project, source, sessionId } = action
                let changed = false
                for (const { text, kind, event, at } of action.observations) {
                    if (at <= state.since || at < now - 7 * day || at > now + 60_000) continue
                    const fingerprint = digest(project.machineId, project.path, kind,
                        text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[。.!！]+$/, ''))
                    const key = digest(project.machineId, project.path, source, sessionId, event, kind)
                    if (state.events.includes(key)) continue
                    const item = state.items.find(i => i.fingerprint === fingerprint)
                    if (item) {
                        item.seen++
                        if (at > item.lastSeen) Object.assign(item, { lastSeen: at, source, sessionId })
                    } else {
                        if (state.items.length >= 160) {
                            let discard = state.items.length - 1
                            while (discard >= 0 && state.items[discard].state === 'active') discard--
                            if (discard < 0) continue
                            state.items.splice(discard, 1)
                        }
                        state.items.unshift({
                            id: crypto.randomUUID(), revision: 1, state: 'pending', fingerprint,
                            text, kind, project, source, sessionId, lastSeen: at, seen: 1, quotes: 0
                        })
                        report().added++
                    }
                    state.events.push(key)
                    changed = true
                }
                if (!changed) return true
                state.events = state.events.slice(-1024)
            } else {
                const item = state.items.find(i => i.id === action.id)
                if (!item || item.revision !== action.revision) return false
                switch (action.action) {
                    case 'approve':
                        if (item.state !== 'pending') return false
                        item.text = action.text
                        item.state = 'active'
                        report().approved++
                        break
                    case 'ignore':
                        if (item.state !== 'pending') return false
                        item.state = 'ignored'
                        report().ignored++
                        break
                    case 'revoke':
                        if (item.state !== 'active') return false
                        item.state = 'pending'
                        break
                    case 'restore':
                        if (item.state !== 'ignored') return false
                        item.state = 'pending'
                        break
                    case 'delete':
                        state.items = state.items.filter(i => i.id !== item.id)
                        break
                    case 'quote':
                        if (!state.enabled || item.state !== 'active' || item.project.machineId !== action.project.machineId
                            || item.project.path !== action.project.path) return false
                        report().quotes++
                        item.quotes++
                        break
                }
                if (action.action !== 'quote') item.revision++
            }
            this.db.query('INSERT OR REPLACE INTO project_growth (owner,body) VALUES (?,?)')
                .run(keyOf(owner), JSON.stringify(state))
            return true
        }).immediate()
    }
}
