import { useSyncExternalStore } from 'react'
import { z } from 'zod'

const tool = z.enum(['attach', 'permission', 'skill', 'terminal', 'schedule', 'scratch', 'plan', 'goal', 'prompts', 'web'])
export type ComposerTool = z.infer<typeof tool>
export const composerTools = tool.options
const defaults: ComposerTool[] = ['attach', 'permission', 'skill']
const changed = 'shapi:composer-tools'
export const toolLimit = (mobile: boolean) => mobile ? 2 : 5
const key = (mobile: boolean) => changed + (mobile ? ':phone' : ':desktop')

function subscribe(update: () => void) {
    window.addEventListener(changed, update)
    window.addEventListener('storage', update)
    return () => {
        window.removeEventListener(changed, update)
        window.removeEventListener('storage', update)
    }
}

function read(mobile: boolean) {
    try {
        return localStorage.getItem(key(mobile))
    } catch {
        return null
    }
}

const selection = z.array(tool).max(5)
export function useComposerTools(mobile: boolean): ComposerTool[] {
    const raw = useSyncExternalStore(subscribe, () => read(mobile), () => null)
    if (raw !== null) {
        try {
            const picked = selection.parse(JSON.parse(raw))
            return composerTools.filter(item => picked.includes(item)).slice(0, toolLimit(mobile))
        } catch {
            // Ignore invalid preferences without disabling the composer.
        }
    }
    return mobile ? [] : defaults
}

export function saveComposerTools(mobile: boolean, tools: ComposerTool[] | null) {
    if (tools && tools.length > toolLimit(mobile)) return false
    try {
        if (tools) localStorage.setItem(key(mobile), JSON.stringify(tools))
        else localStorage.removeItem(key(mobile))
        window.dispatchEvent(new Event(changed))
        return true
    } catch {
        return false
    }
}
