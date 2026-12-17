import { z } from 'zod'
import {
    CLAUDE_EFFORT_OPTIONS,
    CODEX_REASONING_EFFORT_OPTIONS,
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
const projectPreferencesSchema = z.object({
    agent: z.enum(NEW_SESSION_AGENT_OPTIONS),
    model: z.string().trim().min(1),
    effort: z.custom<ClaudeEffort>(value => CLAUDE_EFFORT_OPTIONS.some(option => option.value === value)),
    modelReasoningEffort: z.custom<NewSessionReasoningEffort>(value => CODEX_REASONING_EFFORT_OPTIONS.some(option => option.value === value))
})

export type ProjectLaunchPreferences = {
    agent: AgentType
    model: string
    effort: ClaudeEffort
    modelReasoningEffort: NewSessionReasoningEffort
}

export function projectLaunchPreferencesKey(machineId: string | null | undefined, directory: string | undefined): string | null {
    const path = directory?.trim()
    return machineId && path ? PROJECT_STORAGE_PREFIX + JSON.stringify([machineId, path]) : null
}

export function loadProjectLaunchPreferences(key: string | null): ProjectLaunchPreferences | null {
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

export function saveProjectLaunchPreferences(key: string | null, preferences: ProjectLaunchPreferences): void {
    if (!key) return
    try {
        // Persist only the allowlisted launch settings, never execution permissions.
        localStorage.setItem(key, JSON.stringify(projectPreferencesSchema.parse(preferences)))
    } catch {
        // Storage is optional.
    }
}
