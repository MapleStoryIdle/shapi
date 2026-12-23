import { useEffect, useState, type ComponentProps, type KeyboardEvent } from 'react'
import { useAssistantApi } from '@assistant-ui/react'
import { Autocomplete } from '@/components/ChatInput/Autocomplete'
import { FloatingOverlay } from '@/components/ChatInput/FloatingOverlay'
import type { SessionDetailSource } from '@/components/session-details/types'
import { useTranslation } from '@/lib/use-translation'
import { promptOrder, PromptLibrary } from './PromptLibrary'
import { usePromptTemplates } from './PromptLibraryData'
import { usePromptOptimizer } from './PromptOptimizer'

type Selection = { start: number; end: number }
type LibraryTarget = { initial: ComponentProps<typeof PromptLibrary>['initial']; text: string; selection: Selection }

export function promptShortcut(text: string, selection: Selection) {
    if (selection.start !== selection.end) return null
    const match = /(?:^|\s)((?:;;|；；)([^\s;；]{0,80}))$/u.exec(text.slice(0, selection.start))
    return match ? { start: selection.start - match[1].length, end: selection.start, search: match[2] } : null
}

export function useComposerPrompts(props: {
    source?: SessionDetailSource
    text: string
    selection: Selection
    disabled: boolean
    write: (text: string, cursor?: number) => void
}) {
    const { t } = useTranslation()
    const assistant = useAssistantApi()
    const { source, text, selection, disabled, write } = props
    const [library, setLibrary] = useState<LibraryTarget | null>(null)
    const optimizer = usePromptOptimizer(props)
    const [dismissed, setDismissed] = useState(false)
    const [index, setIndex] = useState(0)
    const shortcut = source && !disabled && !library ? promptShortcut(text, selection) : null
    const visible = Boolean(shortcut && !dismissed)
    const query = usePromptTemplates(source?.api, source?.path, visible, shortcut?.search ?? '')
    const results = (shortcut?.search ? query.templates : promptOrder(query.templates)).slice(0, 12)
    const selected = Math.max(0, Math.min(index, results.length - 1))
    useEffect(() => {
        setDismissed(false)
        setIndex(0)
    }, [text, selection.start, selection.end])

    const choose = (i: number) => {
        const template = results[i]
        if (template && shortcut) setLibrary({ initial: { template }, text, selection: shortcut })
    }
    const onShortcutKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (!visible || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
        if (event.key === 'Escape') setDismissed(true)
        else if (event.key === 'Enter' || (event.key === 'Tab' && results.length)) choose(selected)
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const count = results.length || 1
            setIndex((selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
        } else return false
        event.preventDefault()
        return true
    }

    const open = () => setLibrary({ initial: 'list', text, selection })
    const insert = (content: string) => {
        if (!library || disabled) return
        const draft = assistant.composer().getState().text
        const { start, end } = draft === library.text ? library.selection : { start: draft.length, end: draft.length }
        setLibrary(null)
        optimizer.reset()
        const next = draft.slice(0, start) + content + draft.slice(end)
        write(next, start + content.length)
    }
    const button = source && text.trim() ? optimizer.button : null
    const shortcuts = visible && (
        <div className="absolute bottom-full z-30 mb-2 w-full" data-testid="prompt-shortcuts">
            <FloatingOverlay>
                {results.length ? <Autocomplete compact
                    suggestions={results.map(item => ({ key: item.id, text: item.content, label: item.title,
                        description: item.content.slice(0, 88) }))}
                    selectedIndex={selected}
                    onSelect={choose}
                /> : <p role="status" className="px-4 py-3 text-sm text-[var(--app-hint)]">
                    {t(query.isLoading ? 'promptAssist.loading' : query.isError ? 'promptLibrary.loadFailed' : 'promptLibrary.noMatches')}
                </p>}
            </FloatingOverlay>
        </div>
    )
    return {
        button, shortcuts, onShortcutKey,
        feedback: optimizer.feedback,
        reset: optimizer.reset,
        menu: source ? {
            open,
            save: text.trim() ? () => setLibrary({ initial: { saveText: text }, text, selection }) : undefined,
            settings: text.trim() && !optimizer.busy ? optimizer.openOptions : undefined,
        } : undefined,
        dialogs: library && source ? (
            <PromptLibrary api={source.api} projectPath={source.path} initial={library.initial}
                onClose={() => setLibrary(null)} onInsert={insert} />
        ) : optimizer.dialogs
    }
}
