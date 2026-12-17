/**
 * Codex-specific developer prompt for SHAPI sessions.
 *
 * Injected into both local CLI and remote App Server sessions.
 */

import { trimIdent } from '@/utils/trimIdent';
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
    ${buildSessionCitationSteerInstruction({
        inspectTool: 'functions.hapi__inspect_peer',
        listPeersTool: 'functions.hapi__list_peers'
    })}
    If a Bash result begins with [HAPI Context Filter], its raw output is stored only on this Runner. Use functions.hapi__recall_context with the shown id and a bounded line range only when exact omitted output is needed.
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
