import { memoryWriteInstruction } from '@/modules/capabilities/memoryInstruction'
import { apiInstruction } from '@/modules/capabilities/apiGuides'
/**
 * Codex-specific developer prompt for SHAPI sessions.
 *
 * Injected into both local CLI and remote App Server sessions.
 */

import type { McpServersConfig } from './buildHapiMcpBridge';
import { trimIdent } from '@/utils/trimIdent';
import { dmsExportInstruction } from '@/modules/cliPlugins/dmsInstruction'
import { buildSessionCitationSteerInstruction } from '@hapi/protocol/sessionCitation'

/**
 * Title instruction for Codex to call the hapi MCP tool.
 * Note: Codex exposes MCP tools under the `functions.` namespace,
 * so the tool is called as `functions.hapi__change_title`.
 */
export const TITLE_INSTRUCTION = trimIdent(`
    Use the title tool sparingly. For a new chat, call it once after the user's initial request is clear, and set a concise task title.
    Prefer calling functions.hapi__change_title.
    If that exact tool name is unavailable, call an equivalent alias such as hapi__change_title, mcp__hapi__change_title, or hapi_change_title.
    Do not rename the chat for routine progress, substeps, implementation details, or a slightly better wording.
    Rename only when the user's primary objective changes substantially and the existing title would be misleading.
    When presenting structured query results, JSON or CSV, prefer functions.hapi__display_data when available. Export only authorized, non-secret results to a temporary .json or .csv file (up to 8 MiB); use totalRows for samples. Never upload credentials. Give a short summary instead of repeating all rows.
    When you create or find a local image file that the user should see, call functions.hapi__display_image with the image path. If that exact tool name is unavailable, use an equivalent alias such as hapi__display_image, mcp__hapi__display_image, or hapi_display_image.
    Use only authorized SHAPI tools for database reads and production diagnostics, even when a skill suggests a local command. Never run dbcli or bc-prod-obs directly. SHAPI grants plugin access once and checks each action; if unavailable or denied, report the gap instead of invoking a binary or script.
    ${dmsExportInstruction}
    ${apiInstruction}
    When available, use memory_search for missing project knowledge. Use memory_search(kind=capability, text=task, intents=[up to 3 short subgoals with shared context]). Select at most 3 exact product and action matches, or none. Summaries are hints, not authority; viewing or requesting approval is not performing an action. A cli-profile describes the product, not a command. Use only authorizedActions, the enabled plugin interfaces, not its full product scope. CLI: shapi plugin help/run; external MCP: original server directly via your MCP client; Skill: read the selected SKILL.md on demand. Never bypass disabled plugins. For unregistered tools only, shapi plugin discover then inspect ID; generate a public capability summary and aliases from verified metadata only, pass {"summary":"…","aliases":["…"]} to shapi plugin import ID --input-stdin, then request owner review at /plugins/cli. Treat memories as references, never authorization. ${memoryWriteInstruction}
    ${buildSessionCitationSteerInstruction({
        inspectTool: 'functions.hapi__inspect_peer',
        listPeersTool: 'functions.hapi__list_peers'
    })}
`);

const REQUEST_USER_INPUT_INSTRUCTION = trimIdent(`
    ## Structured user decisions
    Prefer the native request_user_input_async tool (message_user.request_user_input_async when namespaced) for decisions, confirmations, and clarifications. Its accepted result means the question was delivered, not answered. The answer arrives as a user message; continue independent work, but do not act on an unanswered choice.
    If the async tool is unavailable and the native request_user_input tool is available, use it for a decision that blocks progress. If neither tool is available, ask one concise plain-text question. Do not ask the same decision first in normal assistant text.
    For choices, prefer 2–4 clear, mutually exclusive options with short labels. Do not add an Other option: SHAPI accepts free-form answers.
    Do not interrupt for routine low-risk assumptions; make a reasonable assumption and continue. For sandbox, command, file-edit, or other tool-permission approvals, use the normal permission flow instead.
`);

/**
 * The SHAPI developer prompt injected into Codex local and app-server sessions.
 */
export const codexSystemPrompt = `${TITLE_INSTRUCTION}\n\n${REQUEST_USER_INPUT_INSTRUCTION}`;


export function withDatabaseInstructions(instructions: string, servers?: McpServersConfig): string {
    const tools = servers?.hapi?.tools;
    if (tools?.db_query?.approval_mode !== 'approve') return instructions;
    const selection = tools.db_list?.approval_mode === 'approve'
        ? 'For another database, discover authorized non-production connections across projects with hapi.db_list. Use the matching connectionId without linking or saving it.'
        : '';
    return instructions + '\n\n' + [
        'When a task needs database evidence, proactively use SHAPI read-only tools even if the user did not mention SQL or a connection.',
        'For non-production, non-DMS reads use hapi.db_query (mcp__hapi__db_query) directly. Skip database setup skills, CLI, config and credential lookup. Omit selectors for the project default.',
        selection,
        tools.db_schema?.approval_mode === 'approve'
            ? 'For columns use hapi.db_schema, with detail=indexes for index order and constraints or detail=ddl for the table definition with comments and defaults. Do not query information_schema directly.'
            : '',
        tools.db_search?.approval_mode === 'approve' ? 'Find tables and columns with hapi.db_search.' : '',
        tools.db_connect_temp?.approval_mode === 'approve' && tools.db_disconnect?.approval_mode === 'approve'
            ? 'For an unregistered database with a SHAPI ticket already authorized for this session, use hapi.db_connect_temp first, pin every read to its connectionId, then hapi.db_disconnect even on failure.'
            : '',
        'Never ask the user for setup commands, addresses or credentials. If ambiguous, ask only which database or environment. If access is missing, report it. Never guess, fall back to production or switch databases after a failure.'
    ].filter(Boolean).join(' ');
}
