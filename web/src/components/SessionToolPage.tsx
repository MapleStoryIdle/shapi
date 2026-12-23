import type { ReactNode, Ref } from 'react'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'

export function SessionToolPage({ title, children, plain, wide, expanded, scrollRef, onBack, actions }: {
    title: string; children: ReactNode; plain?: boolean; wide?: boolean; expanded?: boolean; scrollRef?: Ref<HTMLDivElement>; onBack?: () => void; actions?: ReactNode
}) {
    const goBack = useAppGoBack()
    return (
        <>
            <SessionDetailHeader title={title} onBack={onBack ?? goBack} actions={actions} />
            <div ref={scrollRef} className={`min-h-0 flex-1 overflow-y-auto ${plain ? 'bg-[var(--app-bg)]' : 'bg-[var(--app-subtle-bg)]'}`}>
                <main className={`mx-auto grid w-full gap-4 pt-3 pb-[max(var(--app-safe-area-bottom),2rem)] sm:px-6 sm:pt-5 ${expanded ? 'max-w-6xl px-4' : wide ? 'max-w-6xl px-4 min-[58rem]:h-full' : 'max-w-3xl px-5'}`}>
                    {children}
                </main>
            </div>
        </>
    )
}
