import { DWClient, TOPIC_ROBOT } from 'dingtalk-stream'
import type { Store } from '../store'
import type { SyncEngine } from '../sync/syncEngine'
import { DingTalkBridge } from './bridge'
import type { DingTalkBotCredentials } from '../store/dingTalkBots'
import { DingTalkMediaClient } from './media'
import { DingTalkStreamingCard } from './card'
import type { DingTalkUploads } from './uploads'
import type { DingTalkPairings } from './pairings'

export type DingTalkConnection = Pick<DingTalkBridge, 'lastDelivery' | 'failuresFor' | 'retryDelivery' | 'stop'> & {
    connected: () => boolean
}

export function connectDingTalkBot(
    config: DingTalkBotCredentials, store: Store, engine: SyncEngine, uploads: DingTalkUploads, pairings: DingTalkPairings
): DingTalkConnection {
    const { id: clientId, clientSecret, namespace } = config
    const media = new DingTalkMediaClient(clientId, clientSecret)
    const bridge = new DingTalkBridge(namespace, clientId, store.dingTalkBindings, engine, undefined,
        (sessionId, refs, robotCode, signal) => uploads.prepare(namespace, sessionId, refs, robotCode, media, signal),
        pairings,
        (target, content, canPublish) => new DingTalkStreamingCard(media, target, content, canPublish),
        sessionId => engine.handleRealtimeEvent({ type: 'session-dingtalk-changed', namespace, sessionId }))
    const client = new DWClient({ clientId, clientSecret, debug: false, keepAlive: false })
    // Retry using a Hub-owned timer so shutdown cannot leave an SDK retry active.
    client.config.autoReconnect = false
    client.config.subscriptions = []
    let stopped = false
    let connecting = false
    client.registerCallbackListener(TOPIC_ROBOT, event => {
        if (stopped) return
        try {
            client.socketCallBackResponse(event.headers.messageId, {})
            void bridge.receive(JSON.parse(event.data)).catch(() => {
                console.warn('[DingTalk] Failed to process robot callback')
            })
        } catch {
            // Do not log untrusted text, tickets, or session webhook URLs.
            console.warn('[DingTalk] Rejected robot callback')
        }
    })

    const connect = async () => {
        if (stopped || client.connected || connecting) return
        connecting = true
        try {
            await client.connect()
            if (stopped) client.disconnect()
        } catch {
            console.warn('[DingTalk] Stream connection failed')
        } finally {
            connecting = false
        }
    }
    const timer = setInterval(() => {
        bridge.pruneFailures()
        media.clearExpiredToken()
        void connect()
    }, 10_000)
    void connect()
    return {
        lastDelivery: bridge.lastDelivery.bind(bridge),
        failuresFor: bridge.failuresFor.bind(bridge),
        retryDelivery: bridge.retryDelivery.bind(bridge),
        connected: () => !stopped && client.connected,
        stop: () => {
            stopped = true
            clearInterval(timer)
            bridge.stop()
            media.clearExpiredToken(Infinity)
            client.disconnect()
        }
    }
}
