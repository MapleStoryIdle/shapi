import { useCallback } from 'react'
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router'

declare module '@tanstack/react-router' {
    interface HistoryState {
        featureOrigin?: '/sessions' | '/features' | '/settings'
        launch?: 'prediction' | 'library' | 'resources' | 'refresh'
        settingsSearch?: string
        returnToTool?: boolean
    }
}

export function useAppGoBack(fallback?: '/plugins' | '/settings' | '/features'): () => void {
    const navigate = useNavigate()
    const router = useRouter()
    const pathname = useLocation({ select: (location) => location.pathname.replace(/\/$/, '') })
    const search = useLocation({ select: (location) => location.search })
    const returnToTool = useLocation({ select: location => location.state?.returnToTool })
    const origin = useLocation({ select: location => location.state?.featureOrigin })

    return useCallback(() => {
        // Pop the actual entry, including its search and launcher state. Pushing the
        // parent here would put the child directly under it on the back stack.
        if (returnToTool || !pathname.startsWith('/sessions/') || pathname === '/sessions/new') {
            if (router.history.canGoBack()) {
                router.history.back()
                return
            }
            const parent = pathname.startsWith('/monitors/') ? '/monitors'
                : pathname.startsWith('/shares/') ? '/shares'
                : pathname.startsWith('/plugins/') || pathname === '/capabilities' ? '/plugins'
                : pathname === '/settings/credentials' ? '/settings'
                : pathname === '/growth/memory-runtime' || pathname === '/growth/settings' ? '/growth'
                : '/sessions'
            void navigate({ to: origin ?? fallback ?? parent, replace: true })
            return
        }

        // For single file view, go back to the source surface when it is explicit.
        if (pathname.match(/^\/sessions\/[^/]+\/file$/)) {
            const from = (search && typeof search === 'object' && 'from' in search)
                ? (search as { from?: unknown }).from
                : undefined

            if (from === 'session') {
                navigate({ to: pathname.replace(/\/file$/, '') })
                return
            }

            const tab = (search && typeof search === 'object' && 'tab' in search)
                ? (search as { tab?: unknown }).tab
                : undefined
            const nextSearch = tab === 'directories' ? { tab: 'directories' as const } : {}

            const filesPath = pathname.replace(/\/file$/, '/files')
            navigate({ to: filesPath, search: nextSearch })
            return
        }

        // Session subviews have explicit parents, independent of the launch history.
        const parentPath = pathname.startsWith('/sessions/codex/') && !pathname.endsWith('/file')
            ? '/sessions' : pathname.replace(/\/[^/]+$/, '') || '/sessions'
        navigate({ to: parentPath })
    }, [navigate, fallback, origin, pathname, returnToTool, router, search])
}
