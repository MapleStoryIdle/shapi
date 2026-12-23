/**
 * 供脚本、IDE 集成和 Agent 读取的 CLI 功能目录。
 *
 * Human-oriented `--help` 会变动排版；自动化请使用 `shapi --hapi-capabilities`
 * 或子命令的 `--hapi-help-json`，其 JSON 字段是稳定的机器接口。
 */
export const HAPI_CLI_CAPABILITIES = {
    schemaVersion: 1,
    ...(typeof __SHAPI_MAC_HELPER__ !== 'undefined' && { macHelperProtocol: 1 }),
    commands: {
        codex: {
            subcommands: {
                resume: {
                    args: ['sessionId'],
                    description: 'Resume a native Codex thread in a SHAPI session.'
                },
                fork: {
                    args: ['sourceSessionId'],
                    description: 'Fork a native Codex thread while preserving its native history, model and reasoning configuration.',
                    sourceRunnerAffinity: 'selected_runner_owns_transcript',
                    localTranscriptRpc: true
                }
            },
            options: ['--permission-mode', '--model', '--model-reasoning-effort', '--service-tier', '--started-by']
        },
        'inspect-peer': {
            sideEffects: 'read_only',
            args: ['sessionIdPrefix'],
            options: ['--limit'],
            acceptsSessionCitation: true
        },
        'ping-peer': {
            sideEffects: 'resume_target_and_send_message',
            args: ['sessionIdPrefix', 'message'],
            options: ['--list', '--message-file', '--wait'],
            acceptsSessionCitation: true,
            requiresInteractiveConfirmation: true,
            rejectsSendingFromAgentSession: true
        },
        share: {
            subcommands: { publish: { args: ['relativeFile'], options: ['--expires', '--session', '--machine', '--feedback', '--feedback-request'] }, revoke: { args: ['shareId'] } },
            sideEffects: 'upload_selected_local_file'
        },
        git: {
            actions: ['status', 'merge', 'continue', 'confirm', 'cancel'],
            requiresManagedSkill: 'git-merge-current-to-target',
            sideEffects: 'merge_commits_and_pushes_source_confirm_pushes_target'
        },
        api: {
            actions: ['list', 'info', 'request', 'register'],
            options: ['--search', '--metadata', '--operation', '--page', '--input-stdin', '--json'],
            requiresManagedSession: true
        },
        plugin: {
            actions: ['list', 'search', 'info', 'doctor', 'help', 'run', 'discover', 'inspect', 'import', 'refresh', 'update', 'routing', 'review'],
            options: ['--intent', '--limit', '--diagnostics', '--origin', '--offset', '--rev', '--profile-rev', '--input-stdin', '--json', '--'],
            requiresManagedSession: true
        },
        db: {
            sideEffects: 'read_only',
            actions: ['list', 'tables', 'schema', 'ddl', 'search', 'query', 'explain'],
            options: ['--env', '--database', '--schema', '--max-rows', '--sql-stdin', '--params']
        },
        mcp: {
            projectCommands: ['grant', 'revoke'],
            projectTools: ['db_list', 'db_tables', 'db_schema', 'db_search', 'db_query', 'db_explain', 'db_add_connection', 'db_connect_temp', 'db_disconnect', 'memory_search', 'memory_suggest', 'memory_save'],
            tools: ['change_title', 'display_image', 'display_data', 'list_peers', 'inspect_peer']
        }
    }
} as const

export type HapiCliCommandName = keyof typeof HAPI_CLI_CAPABILITIES.commands

export function getHapiCliCommandCapabilities(command: HapiCliCommandName): unknown {
    return {
        schemaVersion: HAPI_CLI_CAPABILITIES.schemaVersion,
        command,
        ...HAPI_CLI_CAPABILITIES.commands[command]
    }
}

export function printHapiCliCapabilities(command?: HapiCliCommandName): void {
    console.log(JSON.stringify(command ? getHapiCliCommandCapabilities(command) : HAPI_CLI_CAPABILITIES))
}
