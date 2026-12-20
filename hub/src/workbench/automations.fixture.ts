import { Hono } from 'hono'
import type { AutomationConfig, WorkTask, Session, TextApiInput, TextApiResult, Machine } from '@hapi/protocol/schemas'
import type { SyncEvent } from '@hapi/protocol/types'
import { Store } from '../store'
import { createAutomationRoutes } from '../web/routes/automations'
import { createPromptTemplateRoutes } from '../web/routes/promptTemplates'
import type { WebAppEnv } from '../web/middleware/auth'
import { WorkMetrics } from './metrics'
import { WorkTasks } from './tasks'
import { Automations } from './automations'
import { reportWindow } from './reports'

// Only the Runner boundary is fake. Scheduling, task approval, metrics, the
// prompt library, persistence and HTTP routes use their actual implementations.
export function automationFixture(reply?: (prompt: string) => string) {
    const store = new Store(':memory:')
    const namespace = 'sandbox'
    const sessions = new Map<string, Session>()
    function add(name: string) {
        const metadata = { path: '/project', host: 'fixture', name, machineId: 'demo', flavor: 'codex' as const, startedFromRunner: true }
        const agentState = { controlledByUser: false }
        const saved = store.sessions.getOrCreateSession(crypto.randomUUID(), metadata, agentState, namespace)
        const session: Session = { ...saved, metadata, agentState, active: true, activeAt: Date.now(), thinking: false, thinkingAt: 0,
            todos: undefined, teamState: undefined, permissionMode: 'read-only' }
        sessions.set(session.id, session)
        return session
    }
    const source = add('Sandbox')
    const machine: Machine = { id: 'demo', namespace, seq: 0, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
        metadata: null, metadataVersion: 0, runnerState: null, runnerStateVersion: 0 }
    function seed(text: string, at: number) {
        store.messages.copyMessageToSession(source.id, { createdAt: at, invokedAt: at, localId: crypto.randomUUID(), scheduledAt: null,
            content: { role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'webapp' } } })
    }
    const zone = 'Asia/Shanghai'
    const start = reportWindow(Date.now(), zone).from
    seed('Yesterday benchmark', start - 3600_000)
    seed('Check the timings for A', start + 100)
    seed('Check the timings for B', start + 200)
    seed('api_key=PRIVATE_EXAMPLE', start + 300)
    const calls: TextApiInput[] = []
    const sent: string[] = []
    const notifications: string[] = []
    const listeners = new Set<(event: SyncEvent) => void>()
    const emit = (e: SyncEvent) => listeners.forEach(fn => fn(e))
    const engine = {
        subscribe(fn: (e: SyncEvent) => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
        getSessionsByNamespace: (ns: string) => ns === namespace ? [...sessions.values()] : [],
        getSessionByNamespace: (id: string, ns: string) => ns === namespace ? sessions.get(id) : undefined,
        getOnlineMachinesByNamespace: (ns: string) => machine.active && ns === namespace ? [machine] : [],
        async generateText(_id: string, _ns: string, input: TextApiInput): Promise<TextApiResult> {
            calls.push(input)
            const text = input.kind === 'daily' && input.instructions.includes('recurring user intents')
                ? JSON.stringify({ suggestions: [{ type: 'likely', text: 'Compare the timings for {{feature}}', reason: 'Timing review', tips: [] }] })
                : 'Report: ' + input.text
            return { text, meter: { model: 'gpt-5.6', effort: 'low' }, usage: { total: 81, input: 64, output: 17 } }
        },
        async cancelQueuedMessage() { return { status: 'cancelled' as const, localId: null } },
        async sendMessage(sessionId: string, payload: { text: string; localId?: string | null }) {
            const localId = payload.localId!
            sent.push(payload.text)
            store.messages.addMessage(sessionId, { role: 'user', content: { type: 'text', text: payload.text } }, localId)
            const invokedAt = Date.now()
            store.messages.markMessagesInvoked(sessionId, [localId], invokedAt)
            emit({ type: 'messages-consumed', sessionId, namespace, invokedAt, localIds: [localId], source: 'runner' })
            const turnId = crypto.randomUUID()
            if (reply) {
                const message = store.messages.addMessage(sessionId, {
                    role: 'agent', content: { type: 'codex', data: {
                        type: 'message', final: true, turnId, message: reply(payload.text)
                    } }
                })
                emit({ type: 'message-received', sessionId, namespace, message })
            }
            const message = store.messages.addMessage(sessionId, {
                role: 'agent', content: { type: 'codex', data: { type: 'turn-outcome', outcome: 'completed', turnId } }
            })
            emit({ type: 'message-received', sessionId, namespace, message })
        }
    }
    const metrics = new WorkMetrics(store, engine, { sendToast: async () => 0 })
    const workers: NonNullable<WorkTask['worker']>[] = []
    const tasks = new WorkTasks(store, engine, async (_ns, _source, worker) => {
        workers.push(worker)
        const session = add('Worker')
        session.permissionMode = worker.readOnly || source.permissionMode === 'read-only' ? 'read-only' : 'default'
        return session.id
    })
    const service = new Automations(store, engine, metrics, tasks, {
        async sendToNamespace(_ns, payload) { notifications.push(payload.body) }
    })
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => { c.set('namespace', namespace); return next() })
    app.route('/api/automations', createAutomationRoutes(service))
    app.route('/api', createPromptTemplateRoutes(store.promptTemplates))
    const config: AutomationConfig = {
        name: 'Daily', kind: 'yesterday', sourceSessionId: source.id, path: '/project', machineId: 'demo',
        projectOnly: false, prompt: '', autoSend: false, autoSave: false, newSession: false, locale: 'en',
        enabled: true, notify: true, retries: 1,
        schedule: { timeZone: zone, mode: 'daily', time: '08:30', dayOfWeek: 1, cron: '0 9 * * 1-5' }
    }
    return { store, service, namespace, config, metrics, workers, tasks, sent, calls, app, notifications, machine, source, sessions, engine, add,
        close() { service.stop(); tasks.stop(); store.close() } }
}
