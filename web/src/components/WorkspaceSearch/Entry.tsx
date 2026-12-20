import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceProject } from '../ChatPreviewContext'
import { historyKey } from './history'

const Search = lazy(() => import('./WorkspaceSearch'))
const SearchContext = createContext<(() => void) | undefined>(undefined)
export const useWorkspaceSearch = () => useContext(SearchContext)

export function WorkspaceSearchProvider({ project, children }: { project?: WorkspaceProject; children: ReactNode }) {
    const [active, setActive] = useState<string>()
    const key = project && historyKey(project)
    const open = useCallback(() => setActive(key), [key])
    useEffect(() => {
        if (!key) return
        const handle = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || !(event.metaKey || event.ctrlKey)
                || !event.shiftKey || event.key.toLowerCase() !== 'f' || document.querySelector('[role="dialog"],[role="menu"]')
                || (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]'))) return
            event.preventDefault()
            open()
        }
        window.addEventListener('keydown', handle)
        return () => window.removeEventListener('keydown', handle)
    }, [key, open])
    useEffect(() => { setActive(undefined) }, [key])
    return <SearchContext.Provider value={project ? open : undefined}>
        {children}
        {project && active === key && <Suspense fallback={null}>
            <Search key={key} project={project} close={() => setActive(undefined)} />
        </Suspense>}
    </SearchContext.Provider>
}
