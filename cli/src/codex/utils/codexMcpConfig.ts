/**
 * Utilities for building Codex CLI config arguments (-c) for MCP servers
 * hooks, MCP servers, and developer instructions.
 *
 * Codex CLI accepts -c / --config flags with TOML-formatted key=value pairs.
 * This module generates the appropriate arguments for passing MCP server
 * configuration and developer instructions at runtime.
 */

import { createHash } from 'node:crypto';
import { getHappyCliCommand } from '@/utils/spawnHappyCLI';
import type { McpServersConfig } from './buildHapiMcpBridge';
import type { JevContextFilterRuntime } from '@/jev/contextFilter';

/**
 * Escape a string value for use in a TOML string literal.
 * Handles double quotes, backslashes, and newlines.
 */
function escapeTomlString(value: string): string {
    return value
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replace(/\t/g, '\\t');
}

/**
 * Escape a string value for use in a TOML single-quoted literal string.
 * Only single quotes need escaping (by doubling them).
 */
function escapeTomlLiteralString(value: string): string {
    return value.replace(/'/g, "''");
}

function buildTomlLiteralArray(values: string[]): string {
    const items = values.map((value) => `'${escapeTomlLiteralString(value)}'`);
    return `[${items.join(',')}]`;
}

function shellQuote(value: string): string {
    if (value.length === 0) {
        return '""';
    }

    if (/^[A-Za-z0-9_\/:=-]+$/.test(value)) {
        return value;
    }

    return '"' + value.replace(/(["\\$`])/g, '\\$1') + '"';
}

function shellJoin(parts: string[]): string {
    return parts.map(shellQuote).join(' ');
}

function canonicalJson(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonicalJson);
    }

    if (value && typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>)
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([key, entryValue]) => [key, canonicalJson(entryValue)]);
        return Object.fromEntries(entries);
    }

    return value;
}

function versionForTomlLikeValue(value: unknown): string {
    const serialized = JSON.stringify(canonicalJson(value));
    return `sha256:${createHash('sha256').update(serialized).digest('hex')}`;
}

function buildHookTrustedHash(input: {
    eventName: string;
    matcher?: string;
    command: string;
    timeout: number;
}): string {
    return versionForTomlLikeValue({
        event_name: input.eventName,
        ...(input.matcher ? { matcher: input.matcher } : {}),
        hooks: [
            {
                async: false,
                command: input.command,
                timeout: input.timeout,
                type: 'command'
            }
        ]
    });
}

function sessionFlagsHookStateKey(eventName: string): string {
    const sourcePath = process.platform === 'win32'
        ? 'C:\\<session-flags>\\config.toml'
        : '/<session-flags>/config.toml';
    return `${sourcePath}:${eventName}:0:0`;
}

export function buildSessionStartHookConfigArgs(port: number, token: string): string[] {
    const { command, args } = getHappyCliCommand([
        'hook-forwarder',
        '--port',
        String(port),
        '--token',
        token
    ]);
    const hookCommand = shellJoin([command, ...args]);
    const escapedHookCommand = escapeTomlString(hookCommand);
    const hookConfig = `hooks.SessionStart=[{ hooks = [{ type = "command", command = "${escapedHookCommand}" }] }]`;
    const trustedHash = buildHookTrustedHash({
        eventName: 'session_start',
        command: hookCommand,
        timeout: 600
    });
    const escapedStateKey = escapeTomlString(sessionFlagsHookStateKey('session_start'));
    const hookState = `hooks.state={"${escapedStateKey}"={trusted_hash="${trustedHash}"}}`;
    return ['-c', hookConfig, '-c', hookState];
}

function buildJevContextFilterHookDetails(runtime: JevContextFilterRuntime): {
    command: string;
    trustedHash: string;
    stateKey: string;
} {
    const { command, args } = getHappyCliCommand([
        'hook-forwarder',
        '--jev-context-filter',
        '--cache-dir',
        runtime.cacheDirectory,
        '--preset',
        runtime.settings.preset
    ]);
    const hookCommand = shellJoin([command, ...args]);
    return {
        command: hookCommand,
        trustedHash: buildHookTrustedHash({
            eventName: 'post_tool_use',
            matcher: 'Bash',
            command: hookCommand,
            timeout: 5
        }),
        stateKey: sessionFlagsHookStateKey('post_tool_use')
    };
}

/** CLI `-c` settings for a trusted Codex PostToolUse Bash hook. */
export function buildJevContextFilterHookConfigArgs(runtime: JevContextFilterRuntime): string[] {
    const hook = buildJevContextFilterHookDetails(runtime);
    const hookConfig = `hooks.PostToolUse=[{ matcher = "Bash", hooks = [{ type = "command", command = "${escapeTomlString(hook.command)}", timeout = 5 }] }]`;
    const hookState = `hooks.state={"${escapeTomlString(hook.stateKey)}"={trusted_hash="${hook.trustedHash}"}}`;
    return ['-c', hookConfig, '-c', hookState];
}

/** App-server config equivalent of {@link buildJevContextFilterHookConfigArgs}. */
export function buildJevContextFilterHookConfig(runtime: JevContextFilterRuntime): Record<string, unknown> {
    const hook = buildJevContextFilterHookDetails(runtime);
    return {
        'hooks.PostToolUse': [{
            matcher: 'Bash',
            hooks: [{
                type: 'command',
                command: hook.command,
                timeout: 5
            }]
        }],
        'hooks.state': {
            [hook.stateKey]: { trusted_hash: hook.trustedHash }
        }
    };
}

/**
 * Build -c arguments for MCP server configuration.
 *
 * Generates arguments like:
 *   -c 'mcp_servers.hapi.command="hapi"'
 *   -c 'mcp_servers.hapi.args=['mcp', '--url', 'http://...']'
 *
 * @param mcpServers - Map of server name to server config
 * @returns Array of CLI arguments to pass to codex
 */
export function buildMcpServerConfigArgs(
    mcpServers: McpServersConfig
): string[] {
    const configArgs: string[] = [];

    for (const [name, server] of Object.entries(mcpServers)) {
        // -c 'mcp_servers.<name>.command="<command>"'
        configArgs.push('-c', `mcp_servers.${name}.command="${escapeTomlString(server.command)}"`);

        // -c 'mcp_servers.<name>.args=['arg1','arg2']'
        // Use TOML literal strings to avoid shell-quote mangling on Windows.
        const argsToml = buildTomlLiteralArray(server.args);
        configArgs.push('-c', `mcp_servers.${name}.args=${argsToml}`);

        for (const [toolName, tool] of Object.entries(server.tools ?? {})) {
            if (tool.approval_mode) {
                configArgs.push(
                    '-c',
                    `mcp_servers.${name}.tools.${toolName}.approval_mode="${escapeTomlString(tool.approval_mode)}"`
                );
            }
        }
    }

    return configArgs;
}

/**
 * Build -c argument for developer instructions.
 *
 * Generates argument like:
 *   -c 'developer_instructions="<escaped instructions>"'
 *
 * @param instructions - Developer instructions text
 * @returns Array of CLI arguments to pass to codex
 */
export function buildDeveloperInstructionsArg(instructions: string): string[] {
    const escaped = escapeTomlString(instructions);
    return ['-c', `developer_instructions="${escaped}"`];
}

export function buildModelReasoningEffortConfigArgs(effort: string): string[] {
    return ['-c', `model_reasoning_effort="${escapeTomlString(effort)}"`];
}
