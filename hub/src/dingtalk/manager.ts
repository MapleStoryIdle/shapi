import type { Store } from '../store'
import type { SyncEngine } from '../sync/syncEngine'
import type { DingTalkUploads } from './uploads'
import { connectDingTalkBot, type DingTalkConnection } from './stream'
import { DingTalkPairings } from './pairings'

export class DingTalkManager {
    private readonly connections = new Map<string, DingTalkConnection>()
    readonly pairings: DingTalkPairings

    constructor(
        private readonly store: Store,
        private readonly engine: SyncEngine,
        private readonly uploads: DingTalkUploads
    ) {
        this.pairings = new DingTalkPairings(store.dingTalkBindings)
    }

    start(): void {
        for (const { namespace, id } of this.store.dingTalkBots.registeredTargets()) this.reload(namespace, id)
    }

    connected(namespace: string, id: string): boolean {
        return this.connections.get(JSON.stringify([namespace, id]))?.connected() ?? false
    }

    reload(namespace: string, id: string): void {
        const key = JSON.stringify([namespace, id])
        this.connections.get(key)?.stop()
        this.connections.delete(key)
        if (!this.store.workspaces.getByDataNamespace(namespace)) return
        try {
            const bot = this.store.dingTalkBots.credentials(namespace, id)
            if (bot) this.connections.set(key, connectDingTalkBot(bot, this.store, this.engine, this.uploads, this.pairings))
        } catch {
            console.warn('[DingTalk] Could not start a saved bot')
        }
    }

    stop(): void {
        for (const client of this.connections.values()) client.stop()
        this.connections.clear()
    }
}
