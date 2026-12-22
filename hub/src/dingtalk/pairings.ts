import { randomBytes, randomUUID } from 'node:crypto'
import type { DingTalkBindingMode, DingTalkPairingRequest, DingTalkPairingView } from '@hapi/protocol/schemas'
import type { DingTalkBindingStore } from '../store/dingTalkBindings'

const LIFETIME_MS = 5 * 60_000
const MAX_PENDING = 128

type Owner = { namespace: string; sessionId: string; webSessionId: string }
type Candidate = { targetId: string; name: string }
type Pending = Owner & DingTalkPairingRequest & {
    id: string; code: string; expiresAt: number; candidate?: Candidate
}

function view(entry: Pending): DingTalkPairingView {
    const { id, mode, botId, expiresAt } = entry
    return entry.candidate ? { id, mode, botId, expiresAt, state: 'claimed', name: entry.candidate.name }
        : { id, mode, botId, expiresAt, state: 'waiting', code: entry.code }
}

export class DingTalkPairings {
    private readonly entries = new Map<string, Pending>()

    constructor(
        private readonly bindings: Pick<DingTalkBindingStore, 'bind'>,
        private readonly now = Date.now
    ) {}

    private find(owner: Owner, id?: string): Pending | undefined {
        const now = this.now()
        let found: Pending | undefined
        for (const [code, pending] of this.entries) {
            if (pending.expiresAt <= now) this.entries.delete(code)
            else if (pending.namespace === owner.namespace && pending.sessionId === owner.sessionId
                && pending.webSessionId === owner.webSessionId && (!id || pending.id === id)) found = pending
        }
        return found
    }

    create(owner: Owner, request: DingTalkPairingRequest): DingTalkPairingView | null {
        const previous = this.find(owner)
        if (previous) this.entries.delete(previous.code)
        if (this.entries.size >= MAX_PENDING) return null
        let code: string
        do { code = randomBytes(6).toString('hex').toUpperCase() } while (this.entries.has(code))
        const pending = { ...owner, ...request, code, id: randomUUID(), expiresAt: this.now() + LIFETIME_MS }
        this.entries.set(code, pending)
        return view(pending)
    }

    status(owner: Owner): DingTalkPairingView | null {
        const entry = this.find(owner)
        return entry ? view(entry) : null
    }

    claim(namespace: string, botId: string, mode: DingTalkBindingMode, code: string, candidate: Candidate): boolean {
        const entry = this.entries.get(code)
        if (!entry || entry.candidate || entry.expiresAt <= this.now()
            || entry.namespace !== namespace || entry.botId !== botId || entry.mode !== mode) return false
        const name = candidate.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 120)
        entry.candidate = { targetId: candidate.targetId, name }
        return true
    }

    confirm(owner: Owner, id: string): ReturnType<DingTalkBindingStore['bind']> | 'unavailable' {
        const entry = this.find(owner, id)
        if (!entry?.candidate) return 'unavailable'
        const { botId, mode, candidate } = entry
        const result = this.bindings.bind(owner.namespace, owner.sessionId, botId, mode, candidate.targetId, candidate.name)
        if (result === 'bound') this.cancelSession(owner.namespace, owner.sessionId)
        return result
    }

    cancelSession(namespace: string, sessionId: string): void {
        for (const [code, entry] of this.entries) {
            if (entry.namespace === namespace && entry.sessionId === sessionId) this.entries.delete(code)
        }
    }

    cancelBot(namespace: string, botId: string): void {
        for (const [code, entry] of this.entries) {
            if (entry.namespace === namespace && entry.botId === botId) this.entries.delete(code)
        }
    }
}
