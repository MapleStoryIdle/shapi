/**
 * SHAPI MCP server
 * Provides SHAPI CLI specific tools including chat session title management
 */

import { DisplayDataSchema, sessionMcpTools } from '@hapi/protocol/schemas'
import { configuration } from '@/configuration'
import { applySessionPolicy, disabledMcpTools } from '@/modules/capabilities/settings'
import { readDisplayData } from '@/modules/common/displayData'
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createServer, type IncomingMessage } from "node:http";
import { lstat } from "node:fs/promises";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AddressInfo } from "node:net";
import { z } from "zod";
import { logger } from "@/ui/logger";
import { ApiSessionClient } from "@/api/apiSession";
import { randomUUID } from "node:crypto";
import { detectImageMimeType, readImageHeader, registerGeneratedImage } from "@/modules/common/generatedImages";
import {
    INSPECT_PEER_TOOL_DESCRIPTION,
    SESSION_ID_PREFIX_PARAM_DESCRIPTION
} from '@hapi/protocol/sessionCitation'
import {
    PingPeerError,
    formatInspectPeerReport,
    formatPeerSessionsList,
    inspectPeer,
    listPeerSessions,
    peerListFetchLimit
} from '@/modules/pingPeer/pingPeer'

type StartHappyServerOptions = {
    policyHome?: string;
    emitTitleSummary?: boolean;
};

/**
 * SHAPI MCP 对外暴露的能力清单。
 *
 * 该常量既是 Agent 侧可发现能力的机器可读来源，也用于桥接配置和测试；不要
 * 只注册工具却忘记更新这里。
 */
export const HAPI_MCP_TOOL_NAMES = sessionMcpTools

export function toClaudeAllowedHapiMcpTools(toolNames: readonly string[]): string[] {
    return HAPI_MCP_TOOL_NAMES
        .filter(toolName => toolNames.includes(toolName))
        .map((toolName) => `mcp__hapi__${toolName}`)
}

function createHapiMcpServer(
    client: ApiSessionClient,
    emitTitleSummary: boolean
) {
    const handler = async (title: string) => {
        logger.debug('[hapiMCP] Changing title to:', title);
        try {
            if (emitTitleSummary) {
                client.sendClaudeSessionMessage({
                    type: 'summary',
                    summary: title,
                    leafUuid: randomUUID()
                });
            }

            return { success: true };
        } catch (error) {
            return { success: false, error: String(error) };
        }
    };

    const mcp = new McpServer({
        name: "SHAPI MCP",
        version: "1.0.0",
    });

    const changeTitleInputSchema: z.ZodTypeAny = z.object({
        title: z.string().describe('The new title for the chat session'),
    });

    const displayImageInputSchema: z.ZodTypeAny = z.object({
        path: z.string().describe('Local filesystem path of the image to display to the user'),
        title: z.string().optional().describe('Optional display title or filename for the image'),
    });

    const inspectPeerInputSchema: z.ZodTypeAny = z.object({
        sessionIdPrefix: z.string().trim().min(1).describe(SESSION_ID_PREFIX_PARAM_DESCRIPTION),
        messageLimit: z.number().int().min(1).max(100).optional().describe('Recent message page size (default 30, max 100).')
    });

    const listPeersInputSchema: z.ZodTypeAny = z.object({
        limit: z.number().int().min(1).max(100).optional().describe('Max sessions to return (default 30, max 100).')
    });

    const change_title = mcp.registerTool<any, any>('change_title', {
        description: 'Change the title of the current chat session',
        title: 'Change Chat Title',
        inputSchema: changeTitleInputSchema,
    }, async (args: { title: string }) => {
        const response = await handler(args.title);
        logger.debug('[hapiMCP] Response:', response);

        if (response.success) {
            return {
                content: [
                    {
                        type: 'text' as const,
                        text: `Successfully changed chat title to: "${args.title}"`,
                    },
                ],
                isError: false,
            };
        }

        return {
            content: [
                {
                    type: 'text' as const,
                    text: `Failed to change chat title: ${response.error || 'Unknown error'}`,
                },
            ],
            isError: true,
        };
    });

    const display_data = mcp.registerTool('display_data', {
        description: 'Show a private interactive data card from a local JSON or CSV file in this workspace (24h unless saved). Do not upload credentials.',
        inputSchema: DisplayDataSchema.shape,
    }, async args => {
        try {
            const input = await readDisplayData(args)
            const count = await client.displayData(input)
            return { content: [{ type: 'text', text: 'Displayed data snapshot: ' + count + ' rows' }] }
        } catch {
            return { content: [{ type: 'text', text: 'Display failed. Check Hub support, project/temp file, JSON/CSV format and 8 MiB limit.' }], isError: true }
        }
    })


    const display_image = mcp.registerTool<any, any>('display_image', {
        description: 'Display a local image file inline in the current SHAPI chat session',
        title: 'Display Image',
        inputSchema: displayImageInputSchema,
    }, async (args: { path: string; title?: string }) => {
        logger.debug('[hapiMCP] Display image:', args.path);

        try {
            const info = await lstat(args.path);
            if (!info.isFile()) {
                throw new Error('Path is not a regular file');
            }

            const maxImageBytes = 25 * 1024 * 1024;
            if (info.size > maxImageBytes) {
                throw new Error('Image is too large to display inline');
            }

            const header = await readImageHeader(args.path);
            const mimeType = detectImageMimeType(header);
            if (!mimeType) {
                throw new Error('Unsupported image content');
            }

            const image = registerGeneratedImage({
                id: randomUUID(),
                path: args.path,
                fileName: args.title,
                mimeType,
                size: info.size,
                mtimeMs: info.mtimeMs
            });

            await client.persistGeneratedImage(image);

            client.sendAgentMessage({
                type: 'generated-image',
                imageId: image.id,
                fileName: image.fileName,
                mimeType: image.mimeType,
                sourcePath: image.path,
                sourceMachineId: client.getMachineId() ?? undefined,
                size: image.size,
                mtimeMs: image.mtimeMs,
                id: randomUUID()
            });

            return {
                content: [
                    {
                        type: 'text' as const,
                        text: `Displayed image: ${image.fileName}`,
                    },
                ],
                isError: false,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            logger.debug('[hapiMCP] Failed to display image:', message);
            return {
                content: [
                    {
                        type: 'text' as const,
                        text: `Failed to display image: ${message}`,
                    },
                ],
                isError: true,
            };
        }
    });

    const list_peers = mcp.registerTool<any, any>('list_peers', {
        description: 'List peer SHAPI sessions on the same hub/namespace. Returns id, active state, flavor and name only. Then use inspect_peer with an id.',
        title: 'List Peer Sessions',
        inputSchema: listPeersInputSchema
    }, async (args: { limit?: number }) => {
        try {
            const limit = args.limit ?? 30;
            const sessions = await listPeerSessions({
                limit: peerListFetchLimit(limit, { excludeCaller: true })
            });
            const peers = sessions.filter((session) => session.id !== client.sessionId);
            return {
                content: [{
                    type: 'text' as const,
                    text: formatPeerSessionsList(peers, {
                        maxRows: limit,
                        hasMore: peers.length > limit
                    })
                }],
                isError: false
            };
        } catch (error) {
            const message = error instanceof PingPeerError
                ? error.message
                : error instanceof Error ? error.message : String(error);
            logger.debug('[hapiMCP] Failed to list peers:', message);
            return {
                content: [{ type: 'text' as const, text: `Failed to list peers: ${message}` }],
                isError: true
            };
        }
    });

    const inspect_peer = mcp.registerTool<any, any>('inspect_peer', {
        description: INSPECT_PEER_TOOL_DESCRIPTION,
        title: 'Inspect Peer Session',
        inputSchema: inspectPeerInputSchema
    }, async (args: { sessionIdPrefix: string; messageLimit?: number }) => {
        try {
            const result = await inspectPeer({
                sessionIdPrefix: args.sessionIdPrefix,
                messageLimit: args.messageLimit
            });
            return {
                content: [{ type: 'text' as const, text: formatInspectPeerReport(result) }],
                isError: false
            };
        } catch (error) {
            const message = error instanceof PingPeerError
                ? error.message
                : error instanceof Error ? error.message : String(error);
            logger.debug('[hapiMCP] Failed to inspect peer:', message);
            return {
                content: [{ type: 'text' as const, text: `Failed to inspect peer: ${message}` }],
                isError: true
            };
        }
    });

    const tools = { change_title, display_image, display_data, list_peers, inspect_peer }
    return { mcp, apply: (disabled: ReadonlySet<string>) => applySessionPolicy(tools, disabled) }
}

function readMcpSessionId(req: IncomingMessage): string | undefined {
    const raw = req.headers['mcp-session-id'];
    if (typeof raw === 'string') {
        return raw;
    }
    if (Array.isArray(raw)) {
        return raw[0];
    }
    return undefined;
}

export async function startHappyServer(client: ApiSessionClient, options: StartHappyServerOptions = {}) {
    const emitTitleSummary = options.emitTitleSummary ?? true;
    const transports = new Map<string, StreamableHTTPServerTransport>();
    const mcps = new Map<string, ReturnType<typeof createHapiMcpServer>>();
    const policy = () => disabledMcpTools(options.policyHome ?? configuration.happyHomeDir, client.mcpScope)
    const initial = await policy()

    const createMcpTransport = (disabled: ReadonlySet<string>) => {
        const server = createHapiMcpServer(client, emitTitleSummary)
        server.apply(disabled)
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sessionId) => {
                transports.set(sessionId, transport);
                mcps.set(sessionId, server);
            },
            onsessionclosed: (sessionId) => {
                transports.delete(sessionId);
                const server = mcps.get(sessionId);
                mcps.delete(sessionId);
                void server?.mcp.close();
            },
        });
        void server.mcp.connect(transport);
        return transport;
    };

    const server = createServer(async (req, res) => {
        try {
            const sessionId = readMcpSessionId(req);
            // Recheck on activity only. A cached tool list is not authorization.
            const disabled = req.method === 'POST' && client.mcpScope ? await policy() : initial
            if (sessionId && req.method === 'POST') mcps.get(sessionId)?.apply(disabled)
            const transport = sessionId
                ? transports.get(sessionId)
                : createMcpTransport(disabled);

            if (!transport) {
                if (!res.headersSent) {
                    res.writeHead(404).end();
                }
                return;
            }

            await transport.handleRequest(req, res);
        } catch (error) {
            logger.debug("Error handling request:", error);
            if (!res.headersSent) {
                res.writeHead(500).end();
            }
        }
    });

    const baseUrl = await new Promise<URL>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address() as AddressInfo;
            resolve(new URL(`http://127.0.0.1:${addr.port}`));
        });
    });

    const mcpUrl = baseUrl.toString();
    client.updateMetadata((metadata) => ({
        ...metadata,
        hapiMcpUrl: mcpUrl,
    }));

    return {
        url: mcpUrl,
        toolNames: HAPI_MCP_TOOL_NAMES.filter(name => !initial.has(name)),
        disabledTools: initial,
        stop: () => {
            logger.debug('[hapiMCP] Stopping server');
            for (const { mcp } of mcps.values()) {
                mcp.close();
            }
            transports.clear();
            mcps.clear();
            server.close();
        }
    };
}
