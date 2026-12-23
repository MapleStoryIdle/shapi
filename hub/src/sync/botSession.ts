import type { Session, SyncEngine } from './syncEngine'

export type BotEngine = Pick<SyncEngine, 'getSessionByNamespace' | 'reserveBotTurn' | 'resumeSession'
    | 'sendMessage' | 'subscribe' | 'recordBotDelivery'> & Partial<Pick<SyncEngine, 'waitForCodexAdoption'>>

// iLink only provides an opaque owner ID. Keep a short hint, not the full
// account, when a platform does not supply a human-readable destination.
export function botDeliveryTarget(id: string, name?: string): string {
    const clean = (value: string) => value.replace(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '').trim()
    const display = clean(name ?? '')
    if (display && display !== id) return Array.from(display).slice(0, 80).join('')
    const account = Array.from(clean(id.split('@')[0] ?? ''))
    const visible = Math.min(4, Math.floor(account.length / 2))
    return '••••' + account.slice(account.length - visible).join('')
}

export function isActiveBotSession(session: Session | undefined): session is Session {
    return session?.active === true && session.metadata?.flavor === 'codex'
        && session.metadata.controlOwner !== 'external' && session.metadata.lifecycleState !== 'archived'
        && session.agentState?.controlledByUser === false
}

const BUSY = 'SHAPI 正在处理上一条消息，请稍后重发。'
const OFFLINE = '会话未就绪，请在 SHAPI 打开绑定的远程 Codex 会话。'
const WAKE_FAILED = '未能唤醒原会话，请检查原设备上的 Runner 后重发。'

// Only for authenticated, already bound prompts. Capture scalar IDs: the
// session cache can change in place while the wrapper is being replaced.
export async function withBotSession(
    engine: BotEngine, namespace: string, sessionId: string, valid: () => boolean,
    notice: (message: string) => void | Promise<unknown>,
    run: (stillReady: () => boolean) => Promise<void>,
    options?: { recoverDisconnected: boolean }
): Promise<void> {
    const release = engine.reserveBotTurn(sessionId)
    if (!release) { await notice(BUSY); return }
    try {
        const before = engine.getSessionByNamespace(sessionId, namespace)
        const machine = before?.metadata?.machineId
        const thread = before?.metadata?.codexSessionId
        const original = () => {
            const current = engine.getSessionByNamespace(sessionId, namespace)
            return current?.id === sessionId && current.namespace === namespace
                && current.metadata?.machineId === machine && (!thread || current.metadata?.codexSessionId === thread)
                ? current : undefined
        }
        const transfer = engine.waitForCodexAdoption?.(sessionId, true)
        if (transfer) {
            const ready = await transfer
            if (!valid()) return
            if (!ready) { await notice(WAKE_FAILED); return }
        }
        let session = transfer ? original() : before
        if (session?.id !== sessionId || session.namespace !== namespace) { await notice(OFFLINE); return }
        const meta = session.metadata
        // A lost wrapper can leave a running record without a hibernation marker.
        // Never infer permission to restart a manually stopped or locally owned session.
        const sleeping = meta?.codexHibernated && meta.managedCodexRuntime
        const disconnected = options?.recoverDisconnected && !meta?.codexHibernated
            && meta?.lifecycleState === 'running' && session.agentState?.controlledByUser === false
        if (!session.active && (sleeping || disconnected) && machine && thread
            && meta?.startedFromRunner && meta.flavor === 'codex'
            && meta.lifecycleState !== 'archived' && meta.controlOwner !== 'external'
            && session.agentState?.controlledByUser !== true) {
            // resumeSession coalesces Web + bot wakes and waits for Runner ready.
            const wake = await engine.resumeSession(sessionId, namespace, disconnected
                ? { originalCodex: { machineId: machine, threadId: thread } } : undefined).catch(() => null)
            if (!valid()) return
            session = original()
            if (wake?.type !== 'success' || wake.sessionId !== sessionId || !isActiveBotSession(session)) {
                await notice(WAKE_FAILED)
                return
            }
        } else if (!isActiveBotSession(session)) {
            await notice(OFFLINE)
            return
        }
        if (session.thinking) { await notice(BUSY); return }
        await run(() => isActiveBotSession(original()))
    } finally {
        release()
    }
}
