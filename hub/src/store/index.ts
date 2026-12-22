import { Database } from 'bun:sqlite'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'

import { MachineStore } from './machineStore'
import { MCP_STATS_SCHEMA } from './mcpStats'
import { MessageStore } from './messageStore'
import { PushStore, BARK_SCHEMA } from './pushStore'
import { ProjectStore } from './projects'
import { ZenStore } from './zentao'
import { AutomationStore } from './automations'
import { CapabilityUsageMemoryStore } from './capabilityUsageMemory'
import { PredictionUsageStore } from './predictionUsage'
import { PredictionPreferenceStore } from './predictionPreferences'
import { PredictionLearningStore } from './predictionLearning'
import { SessionStore, SESSION_REMOVAL_INDEXES } from './sessionStore'
import { UserStore } from './userStore'
import { ArtifactStore } from './artifacts'
import { KanbanTaskStore } from './kanbanTasks'
import { MonitorStore, MONITOR_SCHEMA } from './monitors'
import { SessionGroupStore, SESSION_GROUP_SCHEMA } from './sessionGroups'
import { preserveRetiredReviews, BOSS_TASK_SCHEMA, BOSS_REVIEW_SCHEMA } from './retiredReviews'
import { SessionPinStore, SESSION_PIN_SCHEMA } from './sessionPins'
import { DataViewStore, DATA_VIEWS_SCHEMA } from './dataViews'
import { MfaVaultStore, MFA_VAULT_SCHEMA } from './mfaVault'
import { KanbanOrderStore, KANBAN_ORDER_SCHEMA } from './kanbanOrder'
import { SessionLabelStore, SESSION_LABEL_SCHEMA } from './sessionLabels'
import {
    LEGACY_IMPLICITLY_ENABLED_PLUGIN_IDS,
    PluginSettingsStore,
    PLUGIN_SETTINGS_SCHEMA,
} from './pluginSettings'
import { WorkspaceStore, WORKSPACE_SCHEMA } from './workspaces'
import { ManagedSkillPackageStore, MANAGED_SKILL_PACKAGES_SCHEMA } from './managedSkillPackages'
import { MANAGED_SKILL_LIBRARY } from '../managedSkillCatalog.generated'
import { DingTalkBindingStore, DINGTALK_BINDINGS_SCHEMA, migrateDingTalkBindings } from './dingTalkBindings'
import { WechatBotStore, WECHAT_BOTS_SCHEMA } from './wechatBots'
import { DingTalkBotStore, DINGTALK_BOTS_SCHEMA } from './dingTalkBots'
import { PipelineStore, PIPELINES_SCHEMA } from './pipelines'
import { EventRuleStore, migrateEventRules, migrateRuleHistory, RULE_SCHEMA } from './eventRules'
import { WorkTaskStore, WORK_TASK_SCHEMA, migrateWorkTasks } from './workTasks'
import { WorkMetricsStore, WORK_METRICS_SCHEMA, WORK_METRICS_ACK_SCHEMA } from './workMetrics'
import { WorkHandoffStore, WORK_HANDOFF_SCHEMA } from './workHandoffs'
import { configuredReranker } from './memoryReranker'
import { GrowthStore } from './growth'
import { BriefStore, BRIEF_SCHEMA } from './briefs'
import { WorkReportStore, WORK_REPORT_SCHEMA } from './workReports'
import { PromptTemplateStore, PROMPT_TEMPLATES_SCHEMA } from './promptTemplates'
import { FeatureUsageStore, FEATURE_USAGE_SCHEMA } from './featureUsage'
import { DecisionRequestStore, DECISION_REQUEST_SCHEMA } from './decisionRequests'

export type { FeedbackMetadata, KanbanTaskStatus, StoredArtifact, StoredKanbanTask, StoredMachine, StoredMessage, StoredPushSubscription, StoredSession, StoredUser, VersionedUpdateResult } from './types'
export type { CancelQueuedMessageResult, LookupQueuedMessageResult } from './messages'
export { MachineStore } from './machineStore'
export { MessageStore } from './messageStore'
export { PushStore } from './pushStore'
export { SessionStore } from './sessionStore'
export { UserStore } from './userStore'
export { ArtifactStore } from './artifacts'
export { KanbanTaskStore } from './kanbanTasks'
export { DecisionRequestStore } from './decisionRequests'

const SCHEMA_VERSION: number = 53
const REQUIRED_TABLES = ['sessions', 'machines', 'messages', 'users', 'push_subscriptions', 'artifacts', 'kanban_tasks', 'session_groups', 'session_group_assignments', 'session_labels', 'session_pins', 'boss_tasks', 'boss_rounds', 'boss_reviews', 'kanban_order', 'monitors', 'monitor_buckets', 'monitor_incidents', 'monitor_receipts', 'monitor_events', 'bark_settings', 'plugin_settings', 'managed_skill_packages', 'workspaces', 'workspace_access_keys', 'web_sessions', 'runner_pairings', 'dingtalk_bindings', 'dingtalk_bots', 'wechat_bots', 'pipeline_connections', 'pipeline_pushes', 'work_tasks', 'work_handoffs', 'work_task_retired_dispatches', 'work_reports', 'prompt_templates', 'prompt_template_initializations', 'mfa_vaults', 'data_views', 'brief_users', 'brief_days', 'event_rules', 'rule_runs', 'feature_usage_events', 'decision_requests'] as const

export class Store {
    private db: Database
    private readonly _dbPath: string
    private closed: boolean = false

    readonly sessions: SessionStore
    readonly machines: MachineStore
    readonly messages: MessageStore
    readonly users: UserStore
    readonly push: PushStore
    readonly artifacts: ArtifactStore
    readonly kanbanTasks: KanbanTaskStore
    readonly monitors: MonitorStore
    readonly eventRules: EventRuleStore
    readonly workTasks: WorkTaskStore
    readonly workMetrics: WorkMetricsStore
    readonly workHandoffs: WorkHandoffStore
    readonly growth: GrowthStore
    readonly briefs: BriefStore
    readonly workReports: WorkReportStore
    readonly sessionGroups: SessionGroupStore
    readonly sessionPins: SessionPinStore
    readonly dataViews: DataViewStore
    readonly mfaVault: MfaVaultStore
    readonly kanbanOrder: KanbanOrderStore
    readonly sessionLabels: SessionLabelStore
    readonly pluginSettings: PluginSettingsStore
    readonly managedSkillPackages: ManagedSkillPackageStore
    readonly workspaces: WorkspaceStore
    readonly dingTalkBindings: DingTalkBindingStore
    readonly wechatBots: WechatBotStore
    readonly dingTalkBots: DingTalkBotStore
    readonly pipelines: PipelineStore
    readonly projects: ProjectStore
    readonly zentao: ZenStore
    readonly automations: AutomationStore
    readonly capabilityUsageMemory: CapabilityUsageMemoryStore
    readonly predictionUsage: PredictionUsageStore
    readonly predictionPreferences: PredictionPreferenceStore
    readonly predictionLearning: PredictionLearningStore
    readonly promptTemplates: PromptTemplateStore
    readonly featureUsage: FeatureUsageStore
    readonly decisions: DecisionRequestStore

    /**
     * Filesystem path of the underlying SQLite database, or ':memory:' for
     * in-memory stores. Used by the legacy → ACP migrator (#824) to take a
     * backup before a bulk run; treat as read-only.
     */
    get dbPath(): string {
        return this._dbPath
    }

    constructor(dbPath: string) {
        this._dbPath = dbPath
        if (dbPath !== ':memory:' && !dbPath.startsWith('file::memory:')) {
            const dir = dirname(dbPath)
            mkdirSync(dir, { recursive: true, mode: 0o700 })
            try {
                chmodSync(dir, 0o700)
            } catch {}

            if (!existsSync(dbPath)) {
                try {
                    const fd = openSync(dbPath, 'a', 0o600)
                    closeSync(fd)
                } catch {}
            }
        }

        this.db = new Database(dbPath, {
            create: true,
            readwrite: true,
            strict: true
        })
        this.db.exec('PRAGMA journal_mode = WAL')
        this.db.exec('PRAGMA synchronous = NORMAL')
        this.db.exec('PRAGMA foreign_keys = ON')
        this.db.exec('PRAGMA busy_timeout = 5000')
        const bootstrappingLegacyWorkspaces = this.initSchema()
        // An additive index is safe to leave in place on binary rollback.
        // A partial legacy database may not have a messages table yet.
        if (this.getMessageColumnNames().size > 0) {
            this.db.exec(MCP_STATS_SCHEMA)
            this.db.exec(`
                CREATE INDEX IF NOT EXISTS idx_messages_pending_local
                    ON messages(session_id, seq, scheduled_at)
                    WHERE invoked_at IS NULL AND local_id IS NOT NULL;
                CREATE INDEX IF NOT EXISTS idx_cleanup_schedule_without_local_id
                    ON messages(session_id)
                    WHERE invoked_at IS NULL AND scheduled_at IS NOT NULL AND local_id IS NULL;
            `)
        }

        if (dbPath !== ':memory:' && !dbPath.startsWith('file::memory:')) {
            for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
                try {
                    chmodSync(path, 0o600)
                } catch {}
            }
        }

        // Additive indexes also apply to existing databases at this version.
        this.db.exec(SESSION_REMOVAL_INDEXES)

        this.sessions = new SessionStore(this.db)
        this.machines = new MachineStore(this.db)
        this.messages = new MessageStore(this.db)
        this.users = new UserStore(this.db)
        this.push = new PushStore(this.db)
        this.artifacts = new ArtifactStore(this.db)
        this.kanbanTasks = new KanbanTaskStore(this.db)
        this.monitors = new MonitorStore(this.db, dbPath)
        this.eventRules = new EventRuleStore(this.db)
        this.workTasks = new WorkTaskStore(this.db, this.eventRules)
        this.workMetrics = new WorkMetricsStore(this.db)
        this.workHandoffs = new WorkHandoffStore(this.db)
        this.growth = new GrowthStore(this.db, undefined, undefined, configuredReranker())
        this.briefs = new BriefStore(this.db)
        this.workReports = new WorkReportStore(this.db)
        this.sessionGroups = new SessionGroupStore(this.db)
        this.sessionPins = new SessionPinStore(this.db)
        this.dataViews = new DataViewStore(this.db)
        this.mfaVault = new MfaVaultStore(this.db)
        this.kanbanOrder = new KanbanOrderStore(this.db)
        this.sessionLabels = new SessionLabelStore(this.db)
        this.pluginSettings = new PluginSettingsStore(this.db)
        this.managedSkillPackages = new ManagedSkillPackageStore(this.db)
        this.managedSkillPackages.seedBundled(MANAGED_SKILL_LIBRARY)
        this.workspaces = new WorkspaceStore(this.db)
        this.dingTalkBindings = new DingTalkBindingStore(this.db)
        this.wechatBots = new WechatBotStore(this.db, dbPath)
        this.dingTalkBots = new DingTalkBotStore(this.db, dbPath)
        this.pipelines = new PipelineStore(this.db, dbPath)
        this.zentao = new ZenStore(this.db)
        this.projects = new ProjectStore(this.db)
        this.automations = new AutomationStore(this.db)
        this.capabilityUsageMemory = new CapabilityUsageMemoryStore(this.db)
        this.predictionUsage = new PredictionUsageStore(this.db)
        this.predictionPreferences = new PredictionPreferenceStore(this.db)
        this.predictionLearning = new PredictionLearningStore(this.db, viewer => this.growth.learningEnabled(viewer))
        this.growth.attachPredictions(this.predictionLearning)
        this.promptTemplates = new PromptTemplateStore(this.db)
        this.featureUsage = new FeatureUsageStore(this.db)
        this.decisions = new DecisionRequestStore(this.db)
        this.featureUsage.prune(Date.now() - 90 * 86_400_000)
        this.workspaces.bootstrapExistingNamespaces(bootstrappingLegacyWorkspaces)
    }

    finalizeSessionMerge(oldSessionId: string, newSessionId: string, namespace: string): void {
        this.db.transaction(() => {
            preserveRetiredReviews(this.db, namespace, oldSessionId, newSessionId)
            this.dingTalkBindings.moveToMergedSession(namespace, oldSessionId, newSessionId)
            this.wechatBots.moveToMergedSession(namespace, oldSessionId, newSessionId)
            if (!this.sessions.deleteSession(oldSessionId, namespace)) {
                throw new Error('Failed to delete old session during merge')
            }
        })()
    }

    close(): void {
        if (this.closed) return
        this.growth.close()
        this.dataViews.close()
        this.pipelines.close()
        this.db.close()
        this.closed = true

        // Bun's SQLite close uses sqlite3_close_v2 by default, so prepared
        // statements that are already unreachable may keep the underlying file
        // handle alive until the next GC cycle. Windows refuses to remove a
        // directory while those SQLite WAL/SHM handles are still pending.
        if (process.platform === 'win32') {
            Bun.gc(true)
        }
    }

    private initSchema(): boolean {
        const currentVersion = this.getUserVersion()
        // V1/V2/V3 entries cover legacy DBs that pre-date our migration ladder.
        // Each step is idempotent (column-existence guards inside) so we can
        // safely run the full V1→V8 chain in the legacy branch where the DB
        // shape is unknown.
        const buildStepMigrations = (legacy: boolean): Record<number, () => void> => ({
            22: () => this.db.exec(SESSION_GROUP_SCHEMA),
            23: () => this.db.exec(SESSION_PIN_SCHEMA),
            24: () => this.db.exec(KANBAN_ORDER_SCHEMA),
            25: () => this.db.exec(MONITOR_SCHEMA),
            26: () => this.db.exec(SESSION_LABEL_SCHEMA),
            27: () => this.db.exec(PLUGIN_SETTINGS_SCHEMA),
            28: () => this.db.exec(WORKSPACE_SCHEMA),
            30: () => this.migrateFromV30ToV31(),
            31: () => this.migrateFromV31ToV32(),
            32: () => this.db.exec(MANAGED_SKILL_PACKAGES_SCHEMA),
            33: () => {}, // Retired plugin; keep the migration chain contiguous.
            34: () => migrateDingTalkBindings(this.db),
            35: () => migrateDingTalkBindings(this.db),
            37: () => this.db.exec(WECHAT_BOTS_SCHEMA),
            38: () => this.db.exec(PIPELINES_SCHEMA),
            39: () => {
                // Only an existing v39 database could have persisted candidates.
                if (currentVersion === 39) this.db.exec("DELETE FROM pipeline_pushes WHERE json_array_length(data, '$.runs') = 0")
            },
            40: () => this.db.exec(PIPELINES_SCHEMA),
            41: () => this.createWorkbenchSchema(),
            42: () => {
                migrateWorkTasks(this.db)
                this.db.exec(WORK_REPORT_SCHEMA)
            },
            50: () => migrateRuleHistory(this.db),
            51: () => this.db.exec(FEATURE_USAGE_SCHEMA),
            52: () => this.db.exec(DECISION_REQUEST_SCHEMA),
            49: () => migrateEventRules(this.db),
            48: () => this.db.exec(BRIEF_SCHEMA),
            47: () => this.db.exec(DATA_VIEWS_SCHEMA),
            46: () => this.db.exec(MFA_VAULT_SCHEMA),
            45: () => this.db.exec(BOSS_REVIEW_SCHEMA),
            44: () => this.db.exec(BOSS_TASK_SCHEMA),
            43: () => this.db.exec(PROMPT_TEMPLATES_SCHEMA),
            36: () => {
                migrateDingTalkBindings(this.db)
                this.db.exec(DINGTALK_BOTS_SCHEMA)
            },
            29: () => {
                const columns = this.db.query('PRAGMA table_info(monitor_events)').all() as { name: string }[]
                if (!columns.some((column) => column.name === 'incident_id')) this.db.exec('ALTER TABLE monitor_events ADD COLUMN incident_id TEXT REFERENCES monitor_incidents(id) ON DELETE SET NULL')
                this.db.exec('CREATE INDEX IF NOT EXISTS idx_monitor_events_incident ON monitor_events(incident_id)')
            },
            1: () => this.migrateFromV1ToV2(legacy),
            2: () => this.migrateFromV2ToV3(),
            3: () => this.migrateFromV3ToV4(),
            4: () => this.migrateFromV4ToV5(),
            5: () => this.migrateFromV5ToV6(),
            6: () => this.migrateFromV6ToV7(),
            7: () => this.migrateFromV7ToV8(),
            8: () => this.migrateFromV8ToV9(),
            9: () => this.migrateFromV9ToV10(),
            10: () => this.migrateFromV10ToV11(),
            11: () => this.migrateFromV11ToV12(),
            12: () => this.migrateFromV12ToV13(),
            13: () => this.migrateFromV13ToV14(),
            14: () => this.migrateFromV14ToV15(),
            15: () => this.migrateFromV15ToV16(),
            16: () => this.migrateFromV16ToV17(),
            17: () => this.migrateFromV17ToV18(),
            18: () => this.db.exec(MONITOR_SCHEMA),
            19: () => this.db.exec(BARK_SCHEMA),
            20: () => this.db.exec(MONITOR_SCHEMA),
            21: () => {
                const columns = this.db.query('PRAGMA table_info(bark_settings)').all() as { name: string }[]
                if (!columns.some((column) => column.name === 'enabled')) this.db.exec('ALTER TABLE bark_settings ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1')
            }
        })

        if (currentVersion === 0) {
            if (this.hasAnyUserTables()) {
                this.migrateLegacySchemaIfNeeded()
                // Run the full step ladder BEFORE createSchema so legacy tables
                // pick up every later-version column (e.g. invoked_at) via ALTER
                // TABLE.  Without this, createSchema below would try to build
                // idx_messages_session_position over a column that does not
                // exist yet, and CREATE TABLE IF NOT EXISTS would not add the
                // missing column to the existing table.
                const legacySteps = buildStepMigrations(true)
                for (let v = 1; v < SCHEMA_VERSION; v++) {
                    legacySteps[v]?.()
                }
                // Backfill any *missing* tables (sessions, machines, ...) that
                // a partially-built legacy DB may not have yet.
                this.createSchema()
                this.setUserVersion(SCHEMA_VERSION)
                return true
            }

            this.createSchema()
            this.setUserVersion(SCHEMA_VERSION)
            return false
        }

        const stepMigrations = buildStepMigrations(false)
        if (currentVersion < SCHEMA_VERSION && stepMigrations[currentVersion]) {
            for (let v = currentVersion; v < SCHEMA_VERSION; v++) {
                const step = stepMigrations[v]
                if (!step) throw this.buildSchemaMismatchError(currentVersion)
                step()
            }
            this.setUserVersion(SCHEMA_VERSION)
            return true
        }

        if (currentVersion !== SCHEMA_VERSION) {
            throw this.buildSchemaMismatchError(currentVersion)
        }

        this.assertRequiredTablesPresent()
        return false
    }

    private createSchema(): void {
        this.db.exec(FEATURE_USAGE_SCHEMA)
        this.db.exec(DECISION_REQUEST_SCHEMA)
        this.db.exec(PIPELINES_SCHEMA)
        this.db.exec(BOSS_TASK_SCHEMA)
        this.db.exec(BOSS_REVIEW_SCHEMA)
        this.db.exec(PROMPT_TEMPLATES_SCHEMA)
        this.db.exec(WECHAT_BOTS_SCHEMA)
        this.db.exec(DINGTALK_BINDINGS_SCHEMA)
        this.db.exec(DINGTALK_BOTS_SCHEMA)
        this.db.exec(SESSION_GROUP_SCHEMA)
        this.db.exec(SESSION_PIN_SCHEMA)
        this.db.exec(KANBAN_ORDER_SCHEMA)
        this.db.exec(MFA_VAULT_SCHEMA)
        this.db.exec(DATA_VIEWS_SCHEMA)
        this.db.exec(SESSION_LABEL_SCHEMA)
        this.db.exec(BARK_SCHEMA)
        this.db.exec(PLUGIN_SETTINGS_SCHEMA)
        this.db.exec(MANAGED_SKILL_PACKAGES_SCHEMA)
        this.db.exec(WORKSPACE_SCHEMA)
        this.db.exec(MONITOR_SCHEMA)
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                tag TEXT,
                namespace TEXT NOT NULL DEFAULT 'default',
                machine_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                metadata TEXT,
                metadata_version INTEGER DEFAULT 1,
                agent_state TEXT,
                agent_state_version INTEGER DEFAULT 1,
                model TEXT,
                model_reasoning_effort TEXT,
                effort TEXT,
                service_tier TEXT,
                todos TEXT,
                todos_updated_at INTEGER,
                team_state TEXT,
                team_state_updated_at INTEGER,
                active INTEGER DEFAULT 0,
                active_at INTEGER,
                seq INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_sessions_tag ON sessions(tag);
            CREATE INDEX IF NOT EXISTS idx_sessions_tag_namespace ON sessions(tag, namespace);

            CREATE TABLE IF NOT EXISTS machines (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                metadata TEXT,
                metadata_version INTEGER DEFAULT 1,
                runner_state TEXT,
                runner_state_version INTEGER DEFAULT 1,
                active INTEGER DEFAULT 0,
                active_at INTEGER,
                seq INTEGER DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_machines_namespace ON machines(namespace);

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                seq INTEGER NOT NULL,
                local_id TEXT,
                invoked_at INTEGER,
                scheduled_at INTEGER,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, seq);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_local_id ON messages(session_id, local_id) WHERE local_id IS NOT NULL;
            CREATE INDEX IF NOT EXISTS idx_messages_session_position
                ON messages(session_id, COALESCE(invoked_at, created_at) DESC, seq DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_scheduled_pending
                ON messages(scheduled_at)
                WHERE scheduled_at IS NOT NULL AND invoked_at IS NULL;

            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                platform TEXT NOT NULL,
                platform_user_id TEXT NOT NULL,
                namespace TEXT NOT NULL DEFAULT 'default',
                created_at INTEGER NOT NULL,
                UNIQUE(platform, platform_user_id)
            );
            CREATE INDEX IF NOT EXISTS idx_users_platform ON users(platform);
            CREATE INDEX IF NOT EXISTS idx_users_platform_namespace ON users(platform, namespace);

            CREATE TABLE IF NOT EXISTS push_subscriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                namespace TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                p256dh TEXT NOT NULL,
                auth TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(namespace, endpoint)
            );
            CREATE INDEX IF NOT EXISTS idx_push_subscriptions_namespace ON push_subscriptions(namespace);


            CREATE TABLE IF NOT EXISTS artifacts (
                id TEXT PRIMARY KEY, namespace TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
                public_url TEXT, filename TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
                created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_artifacts_namespace ON artifacts(namespace, created_at DESC);

            CREATE TABLE IF NOT EXISTS kanban_tasks (
                artifact_id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                source_session_id TEXT,
                source_type TEXT,
                source_machine_id TEXT,
                source_codex_session_id TEXT,
                source_directory_name TEXT,
                source_git_branch TEXT,
                status TEXT NOT NULL,
                feedback_request TEXT,
                feedback_token_hash TEXT UNIQUE,
                feedback_lease_id TEXT,
                feedback_lease_expires_at INTEGER,
                feedback_filename TEXT,
                feedback_size INTEGER,
                feedback_sha256 TEXT,
                feedback_metadata TEXT,
                feedback_received_at INTEGER,
                review_delivered_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_kanban_tasks_namespace ON kanban_tasks(namespace, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_kanban_tasks_feedback_state
                ON kanban_tasks(status, feedback_token_hash);
        `)
        this.createWorkbenchSchema()
    }

    private createWorkbenchSchema(): void {
        this.db.exec(WORK_TASK_SCHEMA)
        this.db.exec(RULE_SCHEMA)
        this.db.exec(WORK_HANDOFF_SCHEMA)
        this.db.exec(WORK_REPORT_SCHEMA)
        this.db.exec(BRIEF_SCHEMA)
        // Partial legacy databases can reach this step before sessions exists.
        const columns = this.getSessionColumnNames()
        if (['namespace', 'updated_at', 'id'].every(name => columns.has(name))) this.db.exec(WORK_METRICS_SCHEMA)
        const messageColumns = this.getMessageColumnNames()
        if (['session_id', 'invoked_at', 'local_id', 'seq'].every(name => messageColumns.has(name))) this.db.exec(WORK_METRICS_ACK_SCHEMA)
    }

    private migrateLegacySchemaIfNeeded(): void {
        const columns = this.getMachineColumnNames()
        if (columns.size === 0) {
            return
        }

        const hasDaemon = columns.has('daemon_state') || columns.has('daemon_state_version')
        const hasRunner = columns.has('runner_state') || columns.has('runner_state_version')

        if (hasDaemon && hasRunner) {
            throw new Error('SQLite schema has both daemon_state and runner_state columns in machines; manual cleanup required.')
        }

        if (hasDaemon && !hasRunner) {
            this.migrateFromV1ToV2()
        }
    }

    private migrateFromV1ToV2(legacy: boolean = false): void {
        const columns = this.getMachineColumnNames()
        if (columns.size === 0) {
            // In the legacy branch the table may not exist yet — createSchema
            // will build the up-to-date one.  When invoked from the regular
            // upgrade path (user_version >= 1), missing the machines table is
            // still an error.
            if (legacy) return
            throw new Error('SQLite schema missing machines table for v1 to v2 migration.')
        }

        const hasDaemon = columns.has('daemon_state') && columns.has('daemon_state_version')
        const hasRunner = columns.has('runner_state') && columns.has('runner_state_version')

        if (hasRunner && !hasDaemon) {
            return
        }

        if (!hasDaemon) {
            if (legacy) return
            throw new Error('SQLite schema missing daemon_state columns for v1 to v2 migration.')
        }

        try {
            this.db.exec('BEGIN')
            this.db.exec('ALTER TABLE machines RENAME COLUMN daemon_state TO runner_state')
            this.db.exec('ALTER TABLE machines RENAME COLUMN daemon_state_version TO runner_state_version')
            this.db.exec('COMMIT')
            return
        } catch (error) {
            this.db.exec('ROLLBACK')
        }

        try {
            this.db.exec('BEGIN')
            this.db.exec(`
                CREATE TABLE machines_new (
                    id TEXT PRIMARY KEY,
                    namespace TEXT NOT NULL DEFAULT 'default',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    metadata TEXT,
                    metadata_version INTEGER DEFAULT 1,
                    runner_state TEXT,
                    runner_state_version INTEGER DEFAULT 1,
                    active INTEGER DEFAULT 0,
                    active_at INTEGER,
                    seq INTEGER DEFAULT 0
                );
            `)
            this.db.exec(`
                INSERT INTO machines_new (
                    id, namespace, created_at, updated_at,
                    metadata, metadata_version,
                    runner_state, runner_state_version,
                    active, active_at, seq
                )
                SELECT id, namespace, created_at, updated_at,
                       metadata, metadata_version,
                       daemon_state, daemon_state_version,
                       active, active_at, seq
                FROM machines;
            `)
            this.db.exec('DROP TABLE machines')
            this.db.exec('ALTER TABLE machines_new RENAME TO machines')
            this.db.exec('CREATE INDEX IF NOT EXISTS idx_machines_namespace ON machines(namespace)')
            this.db.exec('COMMIT')
        } catch (error) {
            this.db.exec('ROLLBACK')
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(`SQLite schema migration v1->v2 failed: ${message}`)
        }
    }

    private migrateFromV2ToV3(): void {
        return
    }

    private migrateFromV3ToV4(): void {
        const columns = this.getSessionColumnNames()
        // When the legacy branch invokes the full step ladder, an upstream-only
        // DB may not have the sessions table yet — createSchema runs after the
        // ladder.  Skip ALTERs in that case; createSchema will build the table
        // with the up-to-date columns.
        if (columns.size === 0) return
        if (!columns.has('team_state')) {
            this.db.exec('ALTER TABLE sessions ADD COLUMN team_state TEXT')
        }
        if (!columns.has('team_state_updated_at')) {
            this.db.exec('ALTER TABLE sessions ADD COLUMN team_state_updated_at INTEGER')
        }
    }

    private migrateFromV4ToV5(): void {
        const columns = this.getSessionColumnNames()
        if (columns.size === 0) return
        if (!columns.has('model')) {
            this.db.exec('ALTER TABLE sessions ADD COLUMN model TEXT')
        }
    }

    private migrateFromV5ToV6(): void {
        const columns = this.getSessionColumnNames()
        if (columns.size === 0) return
        if (!columns.has('effort')) {
            this.db.exec('ALTER TABLE sessions ADD COLUMN effort TEXT')
        }
    }

    private migrateFromV6ToV7(): void {
        const columns = this.getSessionColumnNames()
        if (columns.size === 0) return
        if (!columns.has('model_reasoning_effort')) {
            this.db.exec('ALTER TABLE sessions ADD COLUMN model_reasoning_effort TEXT')
        }
    }

    private migrateFromV7ToV8(): void {
        const columns = this.getMessageColumnNames()
        if (columns.size === 0) {
            // No messages table yet — createSchema will build the up-to-date one.
            return
        }
        if (!columns.has('invoked_at')) {
            this.db.exec('ALTER TABLE messages ADD COLUMN invoked_at INTEGER')
        }
        // Idempotent (WHERE invoked_at IS NULL); safe to re-run if a previous attempt
        // crashed between ALTER and UPDATE before user_version was bumped.
        this.db.exec('UPDATE messages SET invoked_at = created_at WHERE invoked_at IS NULL')
        // Position index for byPosition pagination — idempotent via IF NOT EXISTS.
        this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_messages_session_position
                ON messages(session_id, COALESCE(invoked_at, created_at) DESC, seq DESC)
        `)
    }

    private migrateFromV8ToV9(): void {
        const columns = this.getMessageColumnNames()
        if (columns.size === 0) {
            // No messages table yet — createSchema will build the up-to-date one.
            return
        }
        if (!columns.has('scheduled_at')) {
            this.db.exec('ALTER TABLE messages ADD COLUMN scheduled_at INTEGER')
        }
        // Partial index for efficient mature scheduled message lookup.
        // Idempotent via IF NOT EXISTS.
        this.db.exec(`
            CREATE INDEX IF NOT EXISTS idx_messages_scheduled_pending
                ON messages(scheduled_at)
                WHERE scheduled_at IS NOT NULL AND invoked_at IS NULL
        `)
    }

    private migrateFromV9ToV10(): void {
        const columns = this.getSessionColumnNames()
        if (columns.size === 0) return
        if (!columns.has('service_tier')) {
            this.db.exec('ALTER TABLE sessions ADD COLUMN service_tier TEXT')
        }
    }

    // Historical removed-feature migrations deliberately remain no-ops. They must not
    // recreate removed tables or columns in fresh or legacy databases.
    private migrateFromV10ToV11(): void {}

    private migrateFromV11ToV12(): void {}

    private migrateFromV12ToV13(): void {}

    private getSessionColumnNames(): Set<string> {
        const rows = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{
            name: string
        }>
        return new Set(rows.map((row) => row.name))
    }

    private getMachineColumnNames(): Set<string> {
        const rows = this.db.prepare('PRAGMA table_info(machines)').all() as Array<{
            name: string
        }>
        return new Set(rows.map((row) => row.name))
    }

    private getMessageColumnNames(): Set<string> {
        const rows = this.db.prepare('PRAGMA table_info(messages)').all() as Array<{
            name: string
        }>
        return new Set(rows.map((row) => row.name))
    }

    private getColumnNames(table: string): Set<string> {
        const rows = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
            name: string
        }>
        return new Set(rows.map((row) => row.name))
    }

    private migrateFromV13ToV14(): void {
        this.db.exec(`CREATE TABLE IF NOT EXISTS artifacts (id TEXT PRIMARY KEY, namespace TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, filename TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER); CREATE INDEX IF NOT EXISTS idx_artifacts_namespace ON artifacts(namespace, created_at DESC);`)
    }

    private migrateFromV14ToV15(): void {
        const columns = this.getColumnNames('artifacts')
        if (columns.size !== 0 && !columns.has('public_url')) {
            this.db.exec('ALTER TABLE artifacts ADD COLUMN public_url TEXT')
        }
    }

    private migrateFromV15ToV16(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS kanban_tasks (
                artifact_id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL,
                source_session_id TEXT,
                status TEXT NOT NULL,
                feedback_request TEXT,
                feedback_token_hash TEXT UNIQUE,
                feedback_lease_id TEXT,
                feedback_lease_expires_at INTEGER,
                feedback_filename TEXT,
                feedback_size INTEGER,
                feedback_sha256 TEXT,
                feedback_metadata TEXT,
                feedback_received_at INTEGER,
                review_delivered_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_kanban_tasks_namespace ON kanban_tasks(namespace, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_kanban_tasks_feedback_state
                ON kanban_tasks(status, feedback_token_hash);
            INSERT OR IGNORE INTO kanban_tasks (
                artifact_id, namespace, status, created_at, updated_at
            )
            SELECT id, namespace, 'published', created_at, created_at FROM artifacts;
        `)
    }

    private migrateFromV16ToV17(): void {
        const columns = this.getColumnNames('kanban_tasks')
        if (columns.size === 0) return
        if (!columns.has('source_type')) this.db.exec('ALTER TABLE kanban_tasks ADD COLUMN source_type TEXT')
        if (!columns.has('source_machine_id')) this.db.exec('ALTER TABLE kanban_tasks ADD COLUMN source_machine_id TEXT')
        if (!columns.has('source_codex_session_id')) this.db.exec('ALTER TABLE kanban_tasks ADD COLUMN source_codex_session_id TEXT')
        // V16 only knew HAPI session ids. Retain their exact routing meaning.
        this.db.exec("UPDATE kanban_tasks SET source_type = 'hapi' WHERE source_type IS NULL AND source_session_id IS NOT NULL")
    }

    private migrateFromV17ToV18(): void {
        const columns = this.getColumnNames('kanban_tasks')
        if (columns.size === 0) return
        if (!columns.has('source_directory_name')) this.db.exec('ALTER TABLE kanban_tasks ADD COLUMN source_directory_name TEXT')
        if (!columns.has('source_git_branch')) this.db.exec('ALTER TABLE kanban_tasks ADD COLUMN source_git_branch TEXT')
    }

    private migrateFromV30ToV31(): void {
        this.db.transaction(() => {
            const workspaceColumns = this.getColumnNames('workspaces')
            if (workspaceColumns.size !== 0 && !workspaceColumns.has('legacy_eligible')) {
                this.db.exec('ALTER TABLE workspaces ADD COLUMN legacy_eligible INTEGER NOT NULL DEFAULT 0')
            }
            // v30 rows are the explicit migration boundary. Fresh v31 rows stay ineligible.
            this.db.exec('UPDATE workspaces SET legacy_eligible=1')
            const accessKeyColumns = this.getColumnNames('workspace_access_keys')
            if (accessKeyColumns.size !== 0) {
                if (!accessKeyColumns.has('bound_machine_id')) this.db.exec('ALTER TABLE workspace_access_keys ADD COLUMN bound_machine_id TEXT')
                if (!accessKeyColumns.has('public_jwk')) this.db.exec('ALTER TABLE workspace_access_keys ADD COLUMN public_jwk TEXT')
                if (!accessKeyColumns.has('public_key_thumbprint')) this.db.exec('ALTER TABLE workspace_access_keys ADD COLUMN public_key_thumbprint TEXT')
            }
            this.db.exec(WORKSPACE_SCHEMA)
        })()
    }

    private migrateFromV31ToV32(): void {
        this.db.exec(PLUGIN_SETTINGS_SCHEMA)
        const namespaces = this.db
            .query('SELECT data_namespace FROM workspaces')
            .all() as Array<{ data_namespace: string }>
        const insert = this.db.query(`
            INSERT OR IGNORE INTO plugin_settings(namespace, plugin_id, enabled, updated_at)
            VALUES(?,?,1,?)
        `)
        const now = Date.now()
        this.db.transaction(() => {
            for (const { data_namespace: namespace } of namespaces) {
                for (const pluginId of LEGACY_IMPLICITLY_ENABLED_PLUGIN_IDS) {
                    insert.run(namespace, pluginId, now)
                }
            }
        })()
    }

    private getUserVersion(): number {
        const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined
        return row?.user_version ?? 0
    }

    private setUserVersion(version: number): void {
        this.db.exec(`PRAGMA user_version = ${version}`)
    }

    private hasAnyUserTables(): boolean {
        const row = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() as { name?: string } | undefined
        return Boolean(row?.name)
    }

    private assertRequiredTablesPresent(): void {
        const placeholders = REQUIRED_TABLES.map(() => '?').join(', ')
        const rows = this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`).all(...REQUIRED_TABLES) as Array<{ name: string }>
        const existing = new Set(rows.map((row) => row.name))
        const missing = REQUIRED_TABLES.filter((table) => !existing.has(table))

        if (missing.length > 0) {
            throw new Error(`SQLite schema is missing required tables (${missing.join(', ')}). ` + 'Back up and rebuild the database, or run an offline migration to the expected schema version.')
        }
    }

    private buildSchemaMismatchError(currentVersion: number): Error {
        const location = this._dbPath === ':memory:' || this._dbPath.startsWith('file::memory:') ? 'in-memory database' : this._dbPath
        return new Error(`SQLite schema version mismatch for ${location}. ` + `Expected ${SCHEMA_VERSION}, found ${currentVersion}. ` + 'This build does not run compatibility migrations. ' + 'Back up and rebuild the database, or run an offline migration to the expected schema version.')
    }
}
