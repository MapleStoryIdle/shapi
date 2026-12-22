import { z } from 'zod'
import { isPermissionModeAllowedForFlavor, PERMISSION_MODES, type PermissionMode } from '@hapi/protocol'
import {
    CLAUDE_EFFORT_OPTIONS,
    CODEX_REASONING_EFFORT_OPTIONS,
    DEFAULT_NEW_SESSION_AGENT,
    NEW_SESSION_AGENT_OPTIONS,
    OPENCODE_REASONING_EFFORT_OPTIONS,
    isNewSessionAgentAvailable,
    type AgentType,
    type ClaudeEffort,
    type NewSessionReasoningEffort
} from './types'

const AGENT_STORAGE_KEY = 'hapi:newSession:agent'
const MODEL_STORAGE_PREFIX = 'hapi:newSession:model:'
const REASONING_EFFORT_STORAGE_PREFIX = 'hapi:newSession:reasoningEffort:'

// New-session picker intentionally exposes only the primary local coding agents.
const VALID_AGENTS = NEW_SESSION_AGENT_OPTIONS

function isValidAgent(agent: string): agent is AgentType {
    return (VALID_AGENTS as readonly string[]).includes(agent)
}

function modelStorageKey(agent: AgentType): string {
    return `${MODEL_STORAGE_PREFIX}${agent}`
}

function reasoningEffortStorageKey(agent: AgentType): string {
    return `${REASONING_EFFORT_STORAGE_PREFIX}${agent}`
}

export function loadPreferredAgent(): AgentType {
    try {
        const stored = localStorage.getItem(AGENT_STORAGE_KEY)
        if (stored && isValidAgent(stored)) {
            return stored
        }
    } catch {
        // Ignore storage errors
    }
    return 'codex'
}

export function savePreferredAgent(agent: AgentType): void {
    try {
        localStorage.setItem(AGENT_STORAGE_KEY, agent)
    } catch {
        // Ignore storage errors
    }
}

export function loadPreferredModel(agent: AgentType): string {
    try {
        const stored = localStorage.getItem(modelStorageKey(agent))
        if (stored?.trim()) {
            return stored
        }
    } catch {
        // Ignore storage errors
    }
    return 'auto'
}

export function savePreferredModel(agent: AgentType, model: string): void {
    try {
        localStorage.setItem(modelStorageKey(agent), model)
    } catch {
        // Ignore storage errors
    }
}

function getReasoningEffortValues(agent: AgentType): readonly string[] {
    if (agent === 'opencode') {
        return OPENCODE_REASONING_EFFORT_OPTIONS.map((option) => option.value)
    }
    return CODEX_REASONING_EFFORT_OPTIONS.map((option) => option.value)
}

export function loadPreferredReasoningEffort(agent: AgentType): NewSessionReasoningEffort {
    try {
        const stored = localStorage.getItem(reasoningEffortStorageKey(agent))
        if (stored && getReasoningEffortValues(agent).includes(stored)) {
            return stored as NewSessionReasoningEffort
        }
    } catch {
        // Ignore storage errors
    }
    return 'default'
}

export function savePreferredReasoningEffort(agent: AgentType, effort: NewSessionReasoningEffort): void {
    try {
        localStorage.setItem(reasoningEffortStorageKey(agent), effort)
    } catch {
        // Ignore storage errors
    }
}

const PROJECT_STORAGE_PREFIX = 'hapi:newSession:project:'
const LAST_SELECTION_KEY = 'hapi:newSession:lastSelection'
const projectPreferencesSchema = z.object({
    agent: z.enum(NEW_SESSION_AGENT_OPTIONS),
    model: z.string().trim().min(1).optional(),
    effort: z.custom<ClaudeEffort>(value => CLAUDE_EFFORT_OPTIONS.some(option => option.value === value)).optional(),
    modelReasoningEffort: z.custom<NewSessionReasoningEffort>(value => CODEX_REASONING_EFFORT_OPTIONS.some(option => option.value === value)).optional(),
    permissionMode: z.enum(PERMISSION_MODES).optional().catch('default')
})

export type ProjectLaunchPreferences = {
    agent: AgentType
    model: string
    effort: ClaudeEffort
    modelReasoningEffort: NewSessionReasoningEffort
    permissionMode: PermissionMode
}

type Selection = Pick<ProjectLaunchPreferences, 'agent'> & Partial<ProjectLaunchPreferences>

export function projectLaunchPreferencesKey(machineId: string | null | undefined, directory: string | undefined): string | null {
    const path = directory?.trim()
    return machineId && path ? PROJECT_STORAGE_PREFIX + JSON.stringify([machineId, path]) : null
}

function readSelection(key: string | null): Selection | null {
    if (!key) return null
    try {
        const raw = localStorage.getItem(key)
        if (!raw) return null
        const parsed = projectPreferencesSchema.safeParse(JSON.parse(raw))
        return parsed.success && isNewSessionAgentAvailable(parsed.data.agent) ? parsed.data : null
    } catch {
        return null
    }
}

export function loadProjectLaunchPreferences(key: string | null): ProjectLaunchPreferences {
    const project = readSelection(key)
    const latest = readSelection(LAST_SELECTION_KEY)
    const preferred = project?.agent ?? latest?.agent ?? loadPreferredAgent()
    const agent = isNewSessionAgentAvailable(preferred) ? preferred : DEFAULT_NEW_SESSION_AGENT
    const selected = { ...(latest?.agent === agent ? latest : null), ...project }
    const mode = selected.permissionMode ?? 'default'
    return {
        agent,
        model: selected.model ?? loadPreferredModel(agent),
        effort: selected.effort ?? 'auto',
        modelReasoningEffort: selected.modelReasoningEffort ?? loadPreferredReasoningEffort(agent),
        permissionMode: isPermissionModeAllowedForFlavor(mode, agent) ? mode : 'default'
    }
}

export function saveProjectLaunchPreferences(key: string | null, selection: Selection): void {
    if (!key) return
    try {
        // Only an explicit pick changes that field. Never scan all directories or
        // turn another directory's fallback into a local override on navigation.
        for (const target of [key, LAST_SELECTION_KEY]) {
            const previous = readSelection(target)
            const next = previous?.agent === selection.agent ? { ...previous, ...selection } : selection
            localStorage.setItem(target, JSON.stringify(projectPreferencesSchema.parse(next)))
        }
    } catch {
        // Storage is optional.
    }
}
