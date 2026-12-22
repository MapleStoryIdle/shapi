import { projectLaunchPreferencesKey } from './preferences'
import { NEW_SESSION_AGENT_OPTIONS, type AgentType, type ClaudeEffort, type NewSessionReasoningEffort, type SessionType } from './types'

const DRAFT_STORAGE_KEY = 'hapi:new-session-form-draft'

export type NewSessionFormDraft = {
    agent: AgentType
    model: string
    cursorSelectedBase: string
    machineId: string | null
    directory?: string
    effort: ClaudeEffort
    modelReasoningEffort: NewSessionReasoningEffort
    yoloMode: boolean
    sessionType: SessionType
    worktreeName: string
}

export function saveNewSessionFormDraft(draft: NewSessionFormDraft): void {
    try {
        sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft))
    } catch {
        // sessionStorage may be unavailable (private mode, quota)
    }
}

export function loadNewSessionFormDraft(): NewSessionFormDraft | null {
    try {
        const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY)
        if (!raw) {
            return null
        }
        const parsed = JSON.parse(raw) as Partial<NewSessionFormDraft>
        if (typeof parsed.agent !== 'string' || typeof parsed.model !== 'string') {
            return null
        }
        // Coerce stale or currently hidden agents (e.g. a previous Cursor draft)
        // back to a launchable default. When the agent is coerced, also drop the
        // agent-dependent fields (model / cursor base / effort) so a hidden
        // agent's model is not carried into the Claude fallback.
        const restoredAgent: AgentType = (NEW_SESSION_AGENT_OPTIONS as readonly string[]).includes(parsed.agent)
            ? (parsed.agent as AgentType)
            : 'codex'
        const agentPreserved = restoredAgent === parsed.agent
        return {
            agent: restoredAgent,
            model: agentPreserved ? parsed.model : 'auto',
            cursorSelectedBase: agentPreserved && typeof parsed.cursorSelectedBase === 'string'
                ? parsed.cursorSelectedBase
                : 'auto',
            machineId: typeof parsed.machineId === 'string' ? parsed.machineId : null,
            ...(typeof parsed.directory === 'string' ? { directory: parsed.directory } : {}),
            effort: agentPreserved ? ((parsed.effort as ClaudeEffort | undefined) ?? 'auto') : 'auto',
            modelReasoningEffort: agentPreserved
                ? ((parsed.modelReasoningEffort as NewSessionReasoningEffort | undefined) ?? 'default')
                : 'default',
            yoloMode: Boolean(parsed.yoloMode),
            sessionType: (parsed.sessionType as SessionType | undefined) ?? 'simple',
            worktreeName: typeof parsed.worktreeName === 'string' ? parsed.worktreeName : ''
        }
    } catch {
        return null
    }
}

export function clearNewSessionFormDraft(): void {
    try {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY)
    } catch {
        // ignore
    }
}

/** Restore draft after Browse → /sessions/new?directory=… remount. */
export function shouldRestoreNewSessionFormDraft(args: {
    initialDirectory?: string
    initialMachineId?: string
}): boolean {
    return Boolean(args.initialDirectory?.trim())
}

export function newSessionDraftMatchesMachine(
    draft: NewSessionFormDraft,
    machineId: string | null | undefined
): boolean {
    if (!draft.machineId || !machineId) {
        return true
    }
    return draft.machineId === machineId
}

export function newSessionDraftMatchesProject(draft: NewSessionFormDraft, machineId: string, directory: string): boolean {
    const target = projectLaunchPreferencesKey(machineId, directory)
    return target !== null && projectLaunchPreferencesKey(draft.machineId, draft.directory) === target
}
