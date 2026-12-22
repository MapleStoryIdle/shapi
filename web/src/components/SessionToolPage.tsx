import type { ReactNode } from 'react'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'

export function SessionToolPage({ title, children, plain, wide, onBack, actions }: {
    title: string; children: ReactNode; plain?: boolean; wide?: boolean; onBack?: () => void; actions?: ReactNode
}) {
    const goBack = useAppGoBack()
    return (
        <>
            <SessionDetailHeader title={title} onBack={onBack ?? goBack} actions={actions} />
            <div className={`min-h-0 flex-1 overflow-y-auto ${plain ? 'bg-[var(--app-bg)]' : 'bg-[var(--app-subtle-bg)]'}`}>
                <main className={`mx-auto grid w-full gap-4 pt-3 pb-[max(var(--app-safe-area-bottom),2rem)] sm:px-6 sm:pt-5 ${wide ? 'max-w-6xl px-4 min-[58rem]:h-full' : 'max-w-3xl px-5'}`}>
                    {children}
                </main>
            </div>
        </>
    )
}
