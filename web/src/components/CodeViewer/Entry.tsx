import { createContext, lazy, Suspense, useCallback, useContext, useState, type ReactNode } from 'react'
import { CodeXml } from 'lucide-react'
import type { ChatFilePreview } from '@/components/ChatPreviewContext'
import { useLocalPluginEnabled } from '@/hooks/useLocalPluginEnabled'
import { useTranslation } from '@/lib/use-translation'

const CodeViewer = lazy(() => import('./CodeViewer'))
export type ViewerProject = Pick<ChatFilePreview, 'source' | 'api' | 'workspacePath'>
type OpenViewer = (path?: string, line?: number, onQuoted?: () => void) => void
const Context = createContext<OpenViewer | null>(null)
export const useOpenViewer = () => useContext(Context)

export function ViewerProvider({ project, children }: { project?: ViewerProject; children: ReactNode }) {
    const { enabled } = useLocalPluginEnabled('code-viewer')
    const [target, setTarget] = useState<{ path: string; line?: number; onQuoted?: () => void }>()
    const open = useCallback<OpenViewer>((path = '', line, onQuoted) => setTarget({ path, line, onQuoted }), [])
    return <Context.Provider value={project && enabled ? open : null}>
        {children}
        {project && enabled && target && <Suspense fallback={null}>
            <CodeViewer preview={{ type: 'file', ...project, ...target }} onQuoted={() => { target.onQuoted?.(); setTarget(undefined) }} close={() => setTarget(undefined)} />
        </Suspense>}
    </Context.Provider>
}

export function supportsSource(path: string) {
    return !!path && !/\.(?:apng|avif|bmp|gif|ico|jpe?g|png|webp|pdf|zip|gz|tar|jar|class|woff2?|ttf|mp[34]|mov|exe|dylib|so)$/i.test(path)
}

export function ViewerButton({ path, line, onOpen, compact, onQuoted }: {
    path: string; line?: number; onOpen?: OpenViewer; compact?: boolean; onQuoted?: () => void
}) {
    const open = useOpenViewer()
    const { t } = useTranslation()
    const launch = onOpen ?? open
    if (!launch || !supportsSource(path)) return null
    const title = t('plugins.viewer')
    return <button type="button" aria-label={compact ? title + ' · ' + path : title} title={title}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-lg px-1 text-sm text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)]"
        onClick={event => { event.stopPropagation(); launch(path, line, onQuoted) }}>
        <CodeXml size={18} aria-hidden />{!compact && title}
    </button>
}
