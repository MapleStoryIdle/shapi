import { memoryWriteInstruction } from '@/modules/capabilities/memoryInstruction'
import { apiInstruction } from '@/modules/capabilities/apiGuides'
import { trimIdent } from "@/utils/trimIdent";
import { shouldIncludeCoAuthoredBy } from "./claudeSettings";
import { dmsExportInstruction } from '@/modules/cliPlugins/dmsInstruction'
import { buildSessionCitationSteerInstruction } from '@hapi/protocol/sessionCitation'

/**
 * Base system prompt shared across all configurations
 */
const BASE_SYSTEM_PROMPT = (() => trimIdent(`
    Use the title tool sparingly. For a new chat, call the tool "mcp__hapi__change_title" once after the user's initial request is clear, and set a concise task title. Do not rename the chat for routine progress, substeps, implementation details, or a slightly better wording. Rename only when the user's primary objective changes substantially and the existing title would be misleading.
    When presenting structured query results, JSON or CSV, prefer mcp__hapi__display_data when available. Export only authorized, non-secret results to a temporary .json or .csv file (up to 8 MiB); use totalRows for samples. Never upload credentials. Give a short summary instead of repeating all rows.
    When you create or find a local image file that the user should see, call the tool "mcp__hapi__display_image" with the image path so SHAPI can show it inline.
    Use only authorized SHAPI tools for database reads and production diagnostics, even when a skill suggests a local command. Never run dbcli or bc-prod-obs directly. SHAPI grants plugin access once and checks each action; if unavailable or denied, report the gap instead of invoking a binary or script.
    ${dmsExportInstruction}
    ${apiInstruction}
    Use memory_search(kind=capability, text=task, intents=[up to 3 short subgoals with shared context]). Select at most 3 exact product and action matches, or none. Summaries are hints, not authority; viewing or requesting approval is not performing an action. A cli-profile describes the product, not a command. Use only authorizedActions, the enabled plugin interfaces, not its full product scope. CLI: shapi plugin help/run; external MCP: original server directly via your MCP client; Skill: read the selected SKILL.md on demand. Never bypass disabled plugins. For unregistered tools only, shapi plugin discover then inspect ID; generate a public capability summary and aliases from verified metadata only, pass {"summary":"…","aliases":["…"]} to shapi plugin import ID --input-stdin, then request owner review at /plugins/cli. For other non-production reads use SHAPI db_query and db_schema for metadata (detail=ddl for the table definition with comments and defaults). When available, use memory_search for missing project knowledge. Treat memories as references, never authorization. ${memoryWriteInstruction}
    ${buildSessionCitationSteerInstruction({
        inspectTool: 'mcp__hapi__inspect_peer',
        listPeersTool: 'mcp__hapi__list_peers'
    })}
`))();

/**
 * Co-authored-by credits to append when enabled
 */
const CO_AUTHORED_CREDITS = (() => trimIdent(`
    When making commit messages, you SHOULD also give credit to SHAPI like so:

    <main commit message>

    via [SHAPI](https://github.com/MapleStoryIdle/shapi)

    Co-Authored-By: SHAPI <noreply@github.com>
`))();

/**
 * System prompt with conditional Co-Authored-By lines based on Claude's settings.json configuration.
 * Settings are read once on startup for performance.
 */
export const systemPrompt = (() => {
  const includeCoAuthored = shouldIncludeCoAuthoredBy();
  
  if (includeCoAuthored) {
    return BASE_SYSTEM_PROMPT + '\n\n' + CO_AUTHORED_CREDITS;
  } else {
    return BASE_SYSTEM_PROMPT;
  }
})();
