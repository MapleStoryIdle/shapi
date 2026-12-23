import { PipelineClient } from './pipelines/provider'
import { ProjectDelivery } from './projects/delivery'
import { ProjectService } from './projects/service'
import { ZenReports } from './zentao/reports'
import { ZenService } from './zentao/service'
import { WechatManager } from './wechat/manager'
import { createConfiguration, type ConfigSource } from './configuration'
import { Store } from './store'
import { SyncEngine, type SyncEvent } from './sync/syncEngine'
import { NotificationHub } from './notifications/notificationHub'
import { MonitoringService } from './monitoring/service'
import { WorkMetrics } from './workbench/metrics'
import { WorkTasks } from './workbench/tasks'
import { WorkAssistant } from './workbench/assistant'
import { Automations } from './workbench/automations'
import { Briefs } from './workbench/briefs'
import { WorkReports } from './workbench/reports'
import type { NotificationChannel } from './notifications/notificationTypes'
import { HappyBot } from './telegram/bot'
import { DingTalkManager } from './dingtalk/manager'
import { DingTalkUploads } from './dingtalk/uploads'
import { startWebServer } from './web/server'
import { getOrCreateJwtSecret } from './config/jwtSecret'
import { createSocketServer } from './socket/server'
import { SSEManager } from './sse/sseManager'
import { getOrCreateVapidKeys } from './config/vapidKeys'
import { PushService } from './push/pushService'
import { PushNotificationChannel } from './push/pushNotificationChannel'
import { ExternalCodexPushNotifier } from './push/externalCodexPushNotifier'
import { VisibilityTracker } from './visibility/visibilityTracker'
import { TunnelManager } from './tunnel'
import { waitForTunnelTlsReady } from './tunnel/tlsGate'
import { ServerChanChannel } from './serverchan/channel'
import QRCode from 'qrcode'
import type { Server as BunServer } from 'bun'
import type { WebSocketData } from '@socket.io/bun-engine'
import { join } from 'node:path'
import { GeneratedImageStore } from './generatedImages/store'
import { ArtifactService } from './artifacts/service'
import { startLocalServices } from './localServices/start'

/** Format config source for logging */
function formatSource(source: ConfigSource | 'generated'): string {
    switch (source) {
        case 'env':
            return 'environment'
        case 'file':
            return 'settings.json'
        case 'default':
            return 'default'
        case 'generated':
            return 'generated'
    }
}

type RelayFlagSource = 'default' | '--relay' | '--no-relay'

function resolveRelayFlag(args: string[]): { enabled: boolean; source: RelayFlagSource } {
    let enabled = false
    let source: RelayFlagSource = 'default'

    for (const arg of args) {
        if (arg === '--relay') {
            enabled = true
            source = '--relay'
        } else if (arg === '--no-relay') {
            enabled = false
            source = '--no-relay'
        }
    }

    return { enabled, source }
}

function normalizeOrigin(value: string): string {
    const trimmed = value.trim()
    if (!trimmed) {
        return ''
    }
    try {
        return new URL(trimmed).origin
    } catch {
        return trimmed
    }
}

function normalizeOrigins(origins: string[]): string[] {
    const normalized = origins
        .map(normalizeOrigin)
        .filter(Boolean)
    if (normalized.includes('*')) {
        return ['*']
    }
    return Array.from(new Set(normalized))
}

function mergeCorsOrigins(base: string[], extra: string[]): string[] {
    if (base.includes('*') || extra.includes('*')) {
        return ['*']
    }
    const merged = new Set<string>()
    for (const origin of base) {
        merged.add(origin)
    }
    for (const origin of extra) {
        merged.add(origin)
    }
    return Array.from(merged)
}

function isActiveHapiCodexSession(
    engine: SyncEngine | null,
    request: { namespace: string; machineId: string; codexSessionId: string }
): boolean {
    return engine?.getSessionsByNamespace(request.namespace).some((session) => {
        return session.active
            && session.metadata?.flavor === 'codex'
            && session.metadata.machineId === request.machineId
            && (
                session.id === request.codexSessionId
                || session.metadata.codexSessionId === request.codexSessionId
            )
    }) ?? false
}

export interface HubInstance {
    stop(): Promise<void>
}

export interface StartHubOptions {
    args?: string[]
}

export async function startHub(options: StartHubOptions = {}): Promise<HubInstance> {
    console.log('SHAPI Hub starting...')

    let syncEngine: SyncEngine | null = null
    let happyBot: HappyBot | null = null
    let webServer: BunServer<WebSocketData> | null = null
    let sseManager: SSEManager | null = null
    let visibilityTracker: VisibilityTracker | null = null
    let notificationHub: NotificationHub | null = null
    let tunnelManager: TunnelManager | null = null
    let localServices: Awaited<ReturnType<typeof startLocalServices>> = null

    // Load configuration (async - loads from env/file with persistence)
    const relayApiDomain = process.env.HAPI_RELAY_API || 'relay.hapi.run'
    const relayFlag = resolveRelayFlag(options.args ?? process.argv)
    const officialWebUrl = process.env.HAPI_OFFICIAL_WEB_URL || 'https://maplestoryidle.github.io/shapi'
    const config = await createConfiguration()
    const baseCorsOrigins = normalizeOrigins(config.corsOrigins)
    const relayCorsOrigin = normalizeOrigin(officialWebUrl)
    const corsOrigins = relayFlag.enabled
        ? mergeCorsOrigins(baseCorsOrigins, relayCorsOrigin ? [relayCorsOrigin] : [])
        : baseCorsOrigins

    // Display CLI API token information
    if (config.cliApiTokenIsNew) {
        console.log('')
        console.log('='.repeat(70))
        console.log('  NEW CLI_API_TOKEN GENERATED')
        console.log('='.repeat(70))
        console.log('')
        console.log(`  Token: ${config.cliApiToken}`)
        console.log('')
        console.log(`  Saved to: ${config.settingsFile}`)
        console.log('')
        console.log('='.repeat(70))
        console.log('')
    } else {
        console.log(`[Hub] CLI_API_TOKEN: loaded from ${formatSource(config.sources.cliApiToken)}`)
    }

    // Display other configuration sources
    console.log(`[Hub] HAPI_LISTEN_HOST: ${config.listenHost} (${formatSource(config.sources.listenHost)})`)
    console.log(`[Hub] HAPI_LISTEN_PORT: ${config.listenPort} (${formatSource(config.sources.listenPort)})`)
    console.log(`[Hub] HAPI_PUBLIC_URL: ${config.publicUrl} (${formatSource(config.sources.publicUrl)})`)

    if (!config.telegramEnabled) {
        console.log('[Hub] Telegram: disabled (no TELEGRAM_BOT_TOKEN)')
    } else {
        const tokenSource = formatSource(config.sources.telegramBotToken)
        console.log(`[Hub] Telegram: enabled (${tokenSource})`)
        const notificationSource = formatSource(config.sources.telegramNotification)
        console.log(`[Hub] Telegram notifications: ${config.telegramNotification ? 'enabled' : 'disabled'} (${notificationSource})`)
    }
    if (config.serverChanSendKey) {
        const source = formatSource(config.sources.serverChanSendKey)
        const notificationSource = formatSource(config.sources.serverChanNotification)
        console.log(`[Hub] ServerChan: enabled (${source})`)
        console.log(`[Hub] ServerChan notifications: ${config.serverChanNotification ? 'enabled' : 'disabled'} (${notificationSource})`)
    } else {
        console.log('[Hub] ServerChan: disabled (no SERVERCHAN_SENDKEY)')
    }

    // Display tunnel status
    if (relayFlag.enabled) {
        console.log(`[Hub] Tunnel: enabled (${relayFlag.source}), API: ${relayApiDomain}`)
    } else {
        console.log(`[Hub] Tunnel: disabled (${relayFlag.source})`)
    }

    const store = new Store(config.dbPath)
    store.workspaces.bootstrapLegacyCredentials(config.cliApiToken)
    const generatedImageStore = new GeneratedImageStore(join(config.dataDir, 'generated-images'))
    const artifactService = new ArtifactService(store, config.dataDir)
    const jwtSecret = await getOrCreateJwtSecret()
    const vapidKeys = await getOrCreateVapidKeys(config.dataDir)
    const vapidSubject = process.env.VAPID_SUBJECT ?? 'https://github.com/MapleStoryIdle/shapi'
    const pushService = new PushService(vapidKeys, vapidSubject, store, config.publicUrl)
    const externalCodexPushNotifier = new ExternalCodexPushNotifier(pushService)

    visibilityTracker = new VisibilityTracker()
    sseManager = new SSEManager(30_000, visibilityTracker)

    const socketServer = createSocketServer({
        store,
        jwtSecret,
        corsOrigins,
        getSession: (sessionId) => {
            if (syncEngine) {
                return syncEngine.getSession(sessionId) ?? null
            }
            return store.sessions.getSession(sessionId)
        },
        onWebappEvent: (event: SyncEvent) => syncEngine?.handleRealtimeEvent(event),
        onSessionAlive: (payload) => syncEngine?.handleSessionAlive(payload),
        onSessionReady: (payload) => syncEngine?.handleSessionReady(payload),
        onSessionEnd: (payload) => syncEngine?.handleSessionEnd(payload),
        onMachineAlive: (payload) => syncEngine?.handleMachineAlive(payload),
        onExternalCodexRequest: (request) => {
            // PostToolUse only clears runner-local state. It must never create
            // a second PWA prompt after the person already answered locally.
            if (request.phase === 'resolved') {
                return
            }
            if (isActiveHapiCodexSession(syncEngine, request)) {
                return
            }
            void externalCodexPushNotifier.send(request).catch((error) => {
                console.error('[ExternalCodexPushNotifier] Failed to send external Codex request notification:', error)
            })
        },
        hibernateCodex: async (sid, threadId, launchId) => syncEngine?.hibernateCodex(sid, threadId, launchId) ?? false,
        canParkCodex: (sid, threadId) => syncEngine?.canParkCodex(sid, threadId) ?? false,
        onBackgroundTaskDelta: (sessionId, delta) => syncEngine?.handleBackgroundTaskDelta(sessionId, delta),
        onSessionActivity: (sessionId, updatedAt) => syncEngine?.recordSessionActivity(sessionId, updatedAt),
        onMessagesConsumed: (sessionId) => syncEngine?.clearQueuedThinkingGrace(sessionId),
        generatedImageStore
    })

    syncEngine = new SyncEngine(store, socketServer.io, socketServer.rpcRegistry, sseManager, generatedImageStore)

    const notificationChannels: NotificationChannel[] = [
        new PushNotificationChannel(pushService, sseManager, visibilityTracker, config.publicUrl)
    ]

    if (config.serverChanSendKey && config.serverChanNotification) {
        notificationChannels.push(new ServerChanChannel(config.serverChanSendKey, config.publicUrl))
    }

    // Initialize Telegram bot (optional)
    if (config.telegramEnabled && config.telegramBotToken) {
        happyBot = new HappyBot({
            syncEngine,
            botToken: config.telegramBotToken,
            publicUrl: config.publicUrl,
            store
        })
        // Only add to notification channels if notifications are enabled
        if (config.telegramNotification) {
            notificationChannels.push(happyBot)
        }
    }

    notificationHub = new NotificationHub(syncEngine, notificationChannels)
    const monitoring = new MonitoringService(store, () => syncEngine, pushService)
    const metrics = new WorkMetrics(store, syncEngine, sseManager)
    const zenReports = new ZenReports(store, syncEngine)
    const assistant = new WorkAssistant(store, syncEngine, metrics, zenReports)
    const tasks = new WorkTasks(store, syncEngine, assistant.spawnWorker.bind(assistant))
    const briefs = new Briefs(store, syncEngine, metrics, zenReports)
    const reports = new WorkReports(store.workReports, assistant, metrics, briefs)
    const projects = new ProjectService(store, syncEngine, tasks, assistant, pushService)
    const delivery = new ProjectDelivery(store, syncEngine, new PipelineClient(globalThis.fetch,
        (ns, runner, request) => syncEngine.queryPipelineProvider(ns, runner, request)))
    const zentao = new ZenService(store, syncEngine, tasks, delivery)
    const automations = new Automations(store, syncEngine, metrics, tasks, pushService, zenReports)

    // Start HTTP service first (before tunnel, so tunnel has something to forward to)
    localServices = await startLocalServices(() => syncEngine, config.publicUrl, process.env, [
        ...config.corsOrigins.map(normalizeOrigin).filter(Boolean), ...(relayFlag.enabled && relayCorsOrigin ? [relayCorsOrigin] : [])
    ])
    const dingTalkUploads = new DingTalkUploads(join(config.dataDir, 'dingtalk-uploads'), syncEngine)
    const dingTalk = new DingTalkManager(store, syncEngine, dingTalkUploads)
    const wechat = new WechatManager(store.wechatBots, syncEngine)
    webServer = await startWebServer({
        projects,
        zentao,
        workbench: { metrics, tasks, assistant, reports, automations, briefs },
        dingTalk,
        wechat,
        getMonitoring: () => monitoring,
        getSyncEngine: () => syncEngine,
        getSseManager: () => sseManager,
        getVisibilityTracker: () => visibilityTracker,
        jwtSecret,
        store,
        vapidPublicKey: vapidKeys.publicKey,
        pushService,
        socketEngine: socketServer.engine,
        corsOrigins,
        relayMode: relayFlag.enabled,
        officialWebUrl,
        getLocalServices: () => localServices?.manager ?? null,
        getLocalServiceHandler: () => localServices?.pathHandler ?? null
    })

    dingTalk.start()
    wechat.start()
    const stopDingTalkUploadCleanup = dingTalkUploads.startCleanup()
    monitoring.start()
    metrics.start()
    reports.start()
    automations.start()
    projects.start()
    zentao.start()
    tasks.start()

    // Start the bot if configured
    if (happyBot) {
        await happyBot.start()
    }

    console.log('')
    console.log('[Web] Hub listening on :' + config.listenPort)
    console.log('[Web] Local:  http://localhost:' + config.listenPort)

    // Initialize tunnel AFTER web service is ready
    let tunnelUrl: string | null = null
    if (relayFlag.enabled) {
        tunnelManager = new TunnelManager({
            localPort: config.listenPort,
            enabled: true,
            apiDomain: relayApiDomain,
            authKey: process.env.HAPI_RELAY_AUTH || null,
            useRelay: process.env.HAPI_RELAY_FORCE_TCP === 'true' || process.env.HAPI_RELAY_FORCE_TCP === '1'
        })

        try {
            tunnelUrl = await tunnelManager.start()
        } catch (error) {
            console.error('[Tunnel] Failed to start:', error instanceof Error ? error.message : error)
            console.log('[Tunnel] Hub continuing without tunnel. Restart without --relay to disable.')
        }
    }

    if (tunnelUrl && tunnelManager) {
        const manager = tunnelManager
        const announceTunnelAccess = async () => {
            const tlsReady = await waitForTunnelTlsReady(tunnelUrl, manager)
            if (!tlsReady) {
                console.log('[Tunnel] Tunnel stopped before TLS was ready.')
                return
            }

            console.log('[Web] Public: ' + tunnelUrl)

            // Authenticated PWA must share the Hub origin so HttpOnly cookies work.
            // Never put long-lived credentials in URLs, QR codes, history, or Referer.
            const directAccessUrl = tunnelUrl

            console.log('')
            console.log('Open in browser:')
            console.log(`  ${directAccessUrl}`)
            console.log('')
            console.log('or scan the QR code to open:')

            // Display QR code for easy mobile access
            try {
                const qrString = await QRCode.toString(directAccessUrl, {
                    type: 'terminal',
                    small: true,
                    margin: 1,
                    errorCorrectionLevel: 'L'
                })
                console.log('')
                console.log(qrString)
            } catch {
                // QR code generation failure should not affect main flow
            }
        }

        void announceTunnelAccess()
    }
    console.log('')
    console.log('SHAPI Hub is ready!')

    return {
        stop: async () => {
            dingTalk.stop()
            wechat.stop()
            stopDingTalkUploadCleanup()
            projects.stop()
            zentao.stop()
            automations.stop()
            reports.stop()
            assistant.stop()
            tasks.stop()
            metrics.stop()
            await monitoring.stop()
            await localServices?.stop()
            await tunnelManager?.stop()
            await happyBot?.stop()
            notificationHub?.stop()
            syncEngine?.stop()
            sseManager?.stop()
            webServer?.stop()
        }
    }
}
