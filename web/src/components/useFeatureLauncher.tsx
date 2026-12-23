import { lazy, Suspense, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useSessions } from '@/hooks/queries/useSessions'
import { useAppContext } from '@/lib/app-context'
import { featureTarget, type Shortcut } from './SessionShortcuts'

const PipelineShortcut = lazy(() => import('./PipelineShortcut').then(module => ({ default: module.PipelineShortcut })))

function ProjectPipelines({ close }: { close: () => void }) {
    const { api } = useAppContext()
    const { sessions } = useSessions(api)
    const navigate = useNavigate()
    return <PipelineShortcut api={api} sessions={sessions} current={null} close={close}
        goToChat={sessionId => void navigate({ to: '/sessions/$sessionId', params: { sessionId } })} />
}

// Both desktop navigation and the feature catalog launch the same shortcuts.
// The session query and pipeline UI mount only on explicit invocation.
export function useFeatureLauncher() {
    const navigate = useNavigate()
    const [pipelines, setPipelines] = useState(false)
    function open(item: Shortcut) {
        if (item.id === 'new') return void navigate({ to: '/sessions/new' })
        if (item.id === 'refresh') return void navigate({ to: '/sessions', state: { launch: 'refresh' } })
        if (item.id === 'pipelines') return setPipelines(true)
        void navigate(featureTarget(item, '/features'))
    }
    const dialog = pipelines && <Suspense fallback={null}><ProjectPipelines close={() => setPipelines(false)} /></Suspense>
    return { open, dialog }
}
