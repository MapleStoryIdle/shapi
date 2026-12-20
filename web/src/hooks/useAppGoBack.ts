import { useCallback } from 'react'
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router'

declare module '@tanstack/react-router' {
    interface HistoryState {
        featureOrigin?: '/sessions' | '/features' | '/settings'
        launch?: 'prediction' | 'library' | 'resources' | 'refresh'
        settingsSearch?: string
    }
}

export function useAppGoBack(fallback?: '/plugins' | '/settings'): () => void {
    const navigate = useNavigate()
    const router = useRouter()
    const pathname = useLocation({ select: (location) => location.pathname })
    const search = useLocation({ select: (location) => location.search })
    const origin = useLocation({ select: location => location.state?.featureOrigin })

    return useCallback(() => {
        if (origin || pathname === '/features') {
            if (router.history.canGoBack()) router.history.back()
            else navigate({ to: origin ?? '/sessions' })
            return
        }
        if (fallback) {
            void navigate({ to: fallback })
            return
        }
        if (pathname === '/plugins/voice' || pathname === '/plugins/terminal') {
            navigate({ to: '/plugins' })
            return
        }

        // Use explicit path navigation for consistent behavior across all environments
        if (pathname === '/sessions/new') {
            navigate({ to: '/sessions' })
            return
        }

        if (['/devices', '/settings', '/automations', '/event-rules', '/monitors', '/shares', '/plugins', '/daily', '/tasks', '/growth'].includes(pathname)) {
            navigate({ to: '/sessions' })
            return
        }

        if (pathname.startsWith('/monitors/')) {
            navigate({ to: '/monitors' })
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

        // For session routes, navigate to parent path
        if (pathname.startsWith('/sessions/')) {
            const parentPath = pathname.replace(/\/[^/]+$/, '') || '/sessions'
            navigate({ to: parentPath })
            return
        }

        // Fallback to history.back() for other cases
        router.history.back()
    }, [navigate, fallback, origin, pathname, router, search])
}
