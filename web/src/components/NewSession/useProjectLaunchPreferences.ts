import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
    loadPreferredAgent,
    loadPreferredModel,
    loadPreferredReasoningEffort,
    loadProjectLaunchPreferences,
    projectLaunchPreferencesKey,
    type ProjectLaunchPreferences
} from './preferences'
import { DEFAULT_NEW_SESSION_AGENT, isNewSessionAgentAvailable } from './types'

type PreferenceDraft = Partial<ProjectLaunchPreferences>

export function useProjectLaunchPreferences(machineId: string | null, directory: string) {
    const projectKey = projectLaunchPreferencesKey(machineId, directory)
    const draftKey = projectKey ?? JSON.stringify(machineId)
    const lastTarget = useRef({ machineId, projectKey, draftKey })
    const [drafts, setDrafts] = useState<Record<string, PreferenceDraft>>({})
    const defaults = useMemo((): ProjectLaunchPreferences => {
        const remembered = loadProjectLaunchPreferences(projectKey)
        if (remembered) return remembered
        const preferred = loadPreferredAgent()
        const agent = isNewSessionAgentAvailable(preferred) ? preferred : DEFAULT_NEW_SESSION_AGENT
        return { agent, model: loadPreferredModel(agent), effort: 'auto', modelReasoningEffort: loadPreferredReasoningEffort(agent) }
    }, [projectKey])

    useLayoutEffect(() => {
        const previous = lastTarget.current
        lastTarget.current = { machineId, projectKey, draftKey }
        // An explicit choice made before picking a directory belongs to the
        // first selected project on that Runner, not to every future project.
        if (previous.projectKey || previous.draftKey === draftKey || (previous.machineId && previous.machineId !== machineId)) return
        setDrafts((current) => {
            const unscoped = current[previous.draftKey]
            if (!unscoped) return current
            const next = { ...current, [draftKey]: { ...unscoped, ...current[draftKey] } }
            delete next[previous.draftKey]
            return next
        })
    }, [machineId, projectKey, draftKey])

    const updatePreferences = useCallback((patch: PreferenceDraft) => {
        setDrafts(current => ({ ...current, [draftKey]: { ...current[draftKey], ...patch } }))
    }, [draftKey])

    return { preferences: { ...defaults, ...drafts[draftKey] }, projectKey, updatePreferences }
}
