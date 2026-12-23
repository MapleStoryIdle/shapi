/**
 * OpenCode-specific system prompt for change_title tool.
 *
 * OpenCode exposes MCP tools with the naming pattern: <server-name>_<tool-name>
 * The hapi MCP server exposes `change_title`, so it's called as `hapi_change_title`.
 */

import { trimIdent } from '@/utils/trimIdent';
import { agentCapabilityInstruction } from '@/modules/capabilities/apiGuides'
import { buildSessionCitationSteerInstruction } from '@hapi/protocol/sessionCitation'

/**
 * Title instruction for OpenCode to call the hapi MCP tool.
 */
export const TITLE_INSTRUCTION = trimIdent(`
    Use the title tool sparingly. For a new chat, call the tool "hapi_change_title" once after the user's initial request is clear, and set a concise task title. Do not rename the chat for routine progress, substeps, implementation details, or a slightly better wording. Rename only when the user's primary objective changes substantially and the existing title would be misleading.
    When presenting structured query results, JSON or CSV, prefer hapi_display_data when available. Export only authorized, non-secret results to a temporary .json or .csv file (up to 8 MiB); use totalRows for samples. Never upload credentials. Give a short summary instead of repeating all rows.
    When you create or find a local image file that the user should see, call the tool "hapi_display_image" with the image path so SHAPI can show it inline.
    ${agentCapabilityInstruction}
    ${buildSessionCitationSteerInstruction({
        inspectTool: 'hapi_inspect_peer',
        listPeersTool: 'hapi_list_peers'
    })}
`);

/**
 * The system prompt to inject for OpenCode sessions.
 */
export const opencodeSystemPrompt = TITLE_INSTRUCTION;

/**
 * Instruction prepended to OpenCode prompts while SHAPI plan mode is active.
 */
export const PLAN_MODE_INSTRUCTION = trimIdent(`
    You are in plan mode. Do not execute tools or make changes. Analyze the request, ask clarifying questions if needed, and respond with a concise implementation plan only.
`);
