import type { Match } from './WorkspaceSearch/Match'
import { supportsSource } from './CodeViewer/Entry'
import { useLocalPluginEnabled } from '@/hooks/useLocalPluginEnabled'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { ApiClient } from '@/api/client'
import { OpenLocalServiceSchema, type LocalServiceSource, type OpenLocalServiceRequest } from '@hapi/protocol/localServices'
import { useMobileSheet } from '@/hooks/useMobileSheet'

export type ChatFilePreview = {
    type: 'file'
    api: ApiClient
    source: LocalServiceSource
    path: string
    workspacePath?: string | null
    line?: number
    lineEnd?: number
    searchMatch?: Match
    column?: number
    anchor?: string
    staged?: boolean
    diff?: boolean
}
export type WorkspaceProject = Pick<ChatFilePreview, 'source' | 'api' | 'workspacePath'>
export type ChatUrlPreview = {
    type: 'url'
    url: string
    localService?: { api: ApiClient; request: OpenLocalServiceRequest }
}
export type ChatPreview = ChatFilePreview | ChatUrlPreview
const Context = createContext<((preview: ChatPreview) => boolean) | null>(null)
type RecentWebPreview = { url: string; icon: string | null; open: () => void }
const RecentWebPreviewContext = createContext<RecentWebPreview | null>(null)
const CodeViewer = lazy(() => import('./CodeViewer/CodeViewer'))
const PreviewDrawer = lazy(() => import('./ChatPreviewDrawer'))
// Search owns its return stack. Only the file destination depends on the local plugin.
export function SearchResultPreview({ preview, close }: { preview: ChatFilePreview; close: () => void }) {
    const { enabled } = useLocalPluginEnabled('code-viewer')
    return <Suspense fallback={null}>
        {enabled && supportsSource(preview.path)
            ? <CodeViewer preview={preview} close={close} fromSearch />
            : <PreviewDrawer preview={preview} open onOpenChange={open => { if (!open) close() }} onSearchBack={close} />}
    </Suspense>
}

const RECENT_WEB_PREVIEW_KEY_PREFIX = 'hapi-recent-web-preview-v1:'
type StoredWebPreview = { url: string; icon?: string | null; localServiceRequest?: OpenLocalServiceRequest }

function recentWebPreviewStorageKey(cacheKey: string): string {
    return `${RECENT_WEB_PREVIEW_KEY_PREFIX}${encodeURIComponent(cacheKey)}`
}

function validWebAddress(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 32_768) return false
    try {
        const url = new URL(value, window.location.href)
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
    } catch {
        return false
    }
}

function readRecentWebPreview(cacheKey: string | undefined, api: ApiClient | undefined): { preview: ChatUrlPreview; icon: string | null } | null {
    if (!cacheKey || typeof window === 'undefined') return null
    try {
        const raw = localStorage.getItem(recentWebPreviewStorageKey(cacheKey))
        if (!raw) return null
        const stored = JSON.parse(raw) as unknown
        if (!stored || typeof stored !== 'object') return null
        const value = stored as Record<string, unknown>
        if (!validWebAddress(value.url)) return null
        if (value.localServiceRequest !== undefined) {
            const request = OpenLocalServiceSchema.safeParse(value.localServiceRequest)
            const address = new URL(value.url, window.location.href)
            if (!api || !request.success || address.origin !== window.location.origin || !address.pathname.endsWith('/local-service')) return null
            return { preview: { type: 'url', url: value.url, localService: { api, request: request.data } }, icon: null }
        }
        if (!previewableWebUrl(value.url)) return null
        const icon = validWebAddress(value.icon) ? value.icon : null
        return { preview: { type: 'url', url: value.url }, icon }
    } catch {
        return null
    }
}

function saveRecentWebPreview(cacheKey: string | undefined, recent: { preview: ChatUrlPreview; icon: string | null } | null): void {
    if (!cacheKey || !recent || typeof window === 'undefined') return
    const stored: StoredWebPreview = recent.preview.localService
        ? { url: recent.preview.url, localServiceRequest: recent.preview.localService.request }
        : { url: recent.preview.url, icon: recent.icon }
    try {
        localStorage.setItem(recentWebPreviewStorageKey(cacheKey), JSON.stringify(stored))
    } catch { /* The shortcut still works until this page closes. */ }
}

export function useChatPreview() { return useContext(Context) }
export function useRecentWebPreview() { return useContext(RecentWebPreviewContext) }

function conventionalFavicon(url: string): string | null {
    try {
        const target = new URL(url, window.location.href)
        return target.protocol === 'https:' || target.protocol === 'http:' ? new URL('/favicon.ico', target.origin).href : null
    } catch {
        return null
    }
}

export function ChatPreviewProvider({ children, cacheKey, api }: { children: ReactNode; cacheKey?: string; api?: ApiClient }) {
    const parent = useChatPreview()
    return parent ? <>{children}</> : <PreviewRoot cacheKey={cacheKey} api={api}>{children}</PreviewRoot>
}

function PreviewRoot({ children, cacheKey, api }: { children: ReactNode; cacheKey?: string; api?: ApiClient }) {
    const { enabled: viewerEnabled } = useLocalPluginEnabled('code-viewer')
    const mobile = useMobileSheet()
    const [preview, setPreview] = useState<ChatPreview | null>(null)
    const [viewSource, setViewSource] = useState(false)
    const [recentWebPreview, setRecentWebPreview] = useState<{ preview: ChatUrlPreview; icon: string | null } | null>(() => readRecentWebPreview(cacheKey, api))
    const [open, setOpen] = useState(false)
    useEffect(() => saveRecentWebPreview(cacheKey, recentWebPreview), [cacheKey, recentWebPreview])
    const openPreview = useCallback((next: ChatPreview) => {
        // An HTTPS chat cannot embed an HTTP site. Keep the click's user activation.
        if (!mobile && next.type === 'url' && !next.localService && window.location.protocol === 'https:') {
            const href = previewableWebUrl(next.url)
            if (href?.startsWith('http:')) {
                setOpen(false)
                window.open(href, '_blank', 'noopener,noreferrer')
                return true
            }
        }
        setViewSource(false)
        setPreview(next)
        if (next.type === 'url') setRecentWebPreview((current) => ({
            preview: next,
            icon: current?.preview.url === next.url ? current.icon : null
        }))
        setOpen(true)
        return true
    }, [mobile])
    const onWebMetadata = useCallback((source: ChatUrlPreview, icon: string | null) => {
        setRecentWebPreview((current) => current?.preview === source ? { ...current, icon } : current)
    }, [])
    const code = viewerEnabled && preview?.type === 'file' && (viewSource || (!preview.diff && !preview.anchor
        && ((preview.line && supportsSource(preview.path)) || /\.(?:[cm]?[jt]sx?|java|kt|go|rs|py|php|c|cc|cpp|h|cs|swift|rb|sql|sh|vue|css|scss|xml|html|ya?ml|json|toml|gradle)$/i.test(preview.path))))
        ? preview : null
    const recent = mobile && recentWebPreview ? {
        url: recentWebPreview.preview.url,
        icon: recentWebPreview.icon ?? (recentWebPreview.preview.localService ? null : conventionalFavicon(recentWebPreview.preview.url)),
        open: () => { openPreview(recentWebPreview.preview) }
    } : null
    return (
        <Context.Provider value={openPreview}>
            <RecentWebPreviewContext.Provider value={recent}>
                {children}
                {code ? open && <Suspense fallback={null}><CodeViewer preview={code} onQuoted={() => setOpen(false)} close={() => viewSource ? setViewSource(false) : setOpen(false)} /></Suspense>
                    : preview ? <Suspense fallback={null}><PreviewDrawer preview={preview} api={api} onViewSource={viewerEnabled ? () => setViewSource(true) : undefined} open={open} onOpenChange={setOpen} onWebMetadata={onWebMetadata} /></Suspense> : null}
            </RecentWebPreviewContext.Provider>
        </Context.Provider>
    )
}

const APP_ROUTE = /^\/(?:sessions(?:\/|$)|browse(?:\/|$)|memory(?:\/|$)|settings(?:\/|$)|local-service(?:\/|$)|shares?(?:\/|$)|monitors(?:\/|$))/

function appRoutePath(pathname: string): string | null {
    const base = import.meta.env.BASE_URL.replace(/\/$/, '')
    if (!base) return pathname
    if (pathname === base) return '/'
    return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : null
}

/** Content HTTP(S) links use previews; HAPI routes, fragments and custom schemes keep their own navigation. */
export function previewableWebUrl(href: string, base = window.location.href): string | null {
    if (!href || /^[#?]/.test(href)) return null
    try {
        const url = new URL(href, base)
        if (!['http:', 'https:'].includes(url.protocol)) return null
        if (url.username || url.password) return null
        const routePath = url.origin === new URL(base).origin ? appRoutePath(url.pathname) : null
        if (routePath && (routePath === '/' || APP_ROUTE.test(routePath))) return null
        return url.href
    } catch { return null }
}
