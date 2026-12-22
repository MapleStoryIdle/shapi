/**
 * Unified MCP bridge setup for Codex local and remote modes.
 *
 * This module provides a single source of truth for starting the hapi MCP
 * bridge server and generating the MCP server configuration that Codex needs.
 */

import { startHappyServer } from '@/claude/utils/startHappyServer';
import { getHappyCliCommand } from '@/utils/spawnHappyCLI';
import type { ApiSessionClient } from '@/api/apiSession';
import { databaseMcpTools, memoryMcpTools } from '@hapi/protocol/schemas';
import { configuration } from '@/configuration';
import { loadEndpoint, projectGrant } from '@/modules/capabilities/grants';
import { disabledMcpTools } from '@/modules/capabilities/settings';

/**
 * MCP server entry configuration.
 */
export type McpToolApprovalMode = 'auto' | 'prompt' | 'approve';

export interface McpServerToolConfig {
    approval_mode?: McpToolApprovalMode;
}

export interface McpServerEntry {
    command: string;
    args: string[];
    env?: { HAPI_HOME: string };
    env_vars?: string[];
    tools?: Record<string, McpServerToolConfig>;
}

/**
 * Map of MCP server names to their configurations.
 */
export type McpServersConfig = Record<string, McpServerEntry>;

/**
 * Result of starting the hapi MCP bridge.
 */
export interface HapiMcpBridge {
    /** The running server instance */
    server: {
        url: string;
        stop: () => void;
    };
    /** MCP server config to pass to Codex (works for both CLI and SDK) */
    mcpServers: McpServersConfig;
}

export interface HapiMcpBridgeOptions {
    projectDirectory?: string;
    emitTitleSummary?: boolean;
}

// Snapshot only the Codex UI policy. The stdio bridge and Runner still check
// the actual grant, tool policy and database target on every request.
export async function databaseToolApprovals(
    home: string, directory: string, scope: string | undefined, disabled: ReadonlySet<string>
): Promise<Record<string, McpServerToolConfig>> {
    if (scope && databaseMcpTools.every(name => disabled.has(name))) return {};
    let blocked = disabled;
    if (scope) {
        if ((await loadEndpoint(home).catch(() => null))?.scope !== scope) return {};
    } else {
        const binding = await projectGrant(home, directory).catch(() => null);
        if (!binding?.grant.database || binding.grant.production) return {};
        blocked = await disabledMcpTools(home, binding.current.scope);
    }
    const tools: Record<string, McpServerToolConfig> = {};
    for (const name of databaseMcpTools) {
        if (!scope && (name === 'db_connect_temp' || name === 'db_disconnect')) continue;
        if (!blocked.has(name)) tools[name] = { approval_mode: 'approve' };
    }
    return tools;
}

/**
 * Start the hapi MCP bridge server and return the configuration
 * needed to connect Codex to it.
 *
 * This is the single source of truth for MCP bridge setup,
 * used by both local and remote launchers.
 */
export async function buildHapiMcpBridge(
    client: ApiSessionClient,
    options: HapiMcpBridgeOptions = {}
): Promise<HapiMcpBridge> {
    const happyServer = await startHappyServer(client, {
        emitTitleSummary: options.emitTitleSummary
    });
    const directory = options.projectDirectory ?? client.mcpDirectory;
    const databaseTools = directory
        ? await databaseToolApprovals(configuration.happyHomeDir, directory, client.mcpScope, happyServer.disabledTools)
        : {};
    const bridgeCommand = getHappyCliCommand(['mcp', '--url', happyServer.url,
        ...(client.mcpScope ? ['--mcp-scope', client.mcpScope, '--memory-session', client.sessionId] : []),
        ...(directory ? ['--project-dir', directory] : [])]);

    const sessionTools = [...happyServer.toolNames, ...(client.mcpScope && directory ? memoryMcpTools : [])]
    const approvals: Record<string, McpServerToolConfig> = { ...databaseTools };
    const pluginRead = client.mcpScope && directory && process.env.HAPI_CLI_PLUGIN_HANDLE
        && process.env.HAPI_SESSION_ID === client.sessionId && !happyServer.disabledTools.has('plugin_read');
    if (pluginRead) approvals.plugin_read = { approval_mode: 'approve' };
    for (const name of sessionTools) {
        if (!happyServer.disabledTools.has(name)) approvals[name] = { approval_mode: 'approve' };
    }
    return {
        server: {
            url: happyServer.url,
            stop: happyServer.stop
        },
        mcpServers: {
            hapi: {
                command: bridgeCommand.command,
                args: bridgeCommand.args,
                // Only the managed SHAPI stdio child needs the session binding.
                // Names only: never put the handle value in argv or serialized config.
                ...(pluginRead ? { env_vars: ['HAPI_CLI_PLUGIN_HANDLE', 'HAPI_SESSION_ID'] } : {}),
                ...(process.env.HAPI_HOME ? { env: { HAPI_HOME: configuration.happyHomeDir } } : {}),
                tools: approvals
            }
        }
    };
}
