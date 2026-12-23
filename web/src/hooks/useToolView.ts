import { useLocation, useNavigate } from '@tanstack/react-router'

type View = { status?: string; board?: boolean }

declare module '@tanstack/react-router' {
    interface HistoryState {
        toolView?: View & { path: string }
    }
}

// A filter change is not a navigation step. Keep it on the current entry only.
export function useToolView() {
    const navigate = useNavigate()
    const path = useLocation({ select: location => location.pathname })
    const saved = useLocation({ select: location => location.state.toolView })
    const value = saved?.path === path ? saved : undefined
    function update(patch: View) {
        void navigate({
            replace: true, resetScroll: false, search: true, hash: true,
            state: previous => ({ ...previous, toolView: { ...value, ...patch, path } })
        })
    }
    return { value, update }
}

export type ToolView = ReturnType<typeof useToolView>
