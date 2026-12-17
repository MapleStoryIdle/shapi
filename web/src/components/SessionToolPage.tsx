import type { ReactNode } from 'react'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { SessionDetailHeader } from '@/components/SessionDetailHeader'

export function SessionToolPage({ title, children, plain }: { title: string; children: ReactNode; plain?: boolean }) {
    const goBack = useAppGoBack()
    return (
        <>
            <SessionDetailHeader title={title} onBack={goBack} />
            <div className={`min-h-0 flex-1 overflow-y-auto ${plain ? 'bg-[var(--app-bg)]' : 'bg-[var(--app-subtle-bg)]'}`}>
                <main className="mx-auto grid w-full max-w-3xl gap-4 px-5 pt-3 pb-[max(var(--app-safe-area-bottom),2rem)] sm:px-6 sm:pt-5">
                    {children}
                </main>
            </div>
        </>
    )
}
