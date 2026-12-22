import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Spinner } from '@/components/Spinner'
import { useOptionalHappyChatContext } from '@/components/AssistantChat/context'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'

const MarkdownRenderer = lazy(() => import('@/components/MarkdownRenderer').then((module) => ({ default: module.MarkdownRenderer })))

export function getSkillMarkdownBody(content: string): string {
    return content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trimStart()
}

export function SkillPreviewTrigger(props: {
    skillName: string
    label: string
    children: ReactNode
    className?: string
    dataKind?: string
}) {
    const ctx = useOptionalHappyChatContext()
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [content, setContent] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        if (!open || content !== null || error !== null) return
        if (!ctx) {
            setError(t('skillDetail.unavailable'))
            return
        }

        let cancelled = false
        const load = async () => {
            try {
                const target = ctx.fileLinkTarget
                const result = target?.type === 'native-codex'
                    ? await ctx.api.readCodexSessionSkill(target.sessionId, target.machineId, props.skillName)
                    : await ctx.api.readSkill(ctx.sessionId, props.skillName)
                if (cancelled) return
                if (result.success) setContent(result.content)
                else setError(result.error)
            } catch (reason) {
                if (!cancelled) {
                    setError(reason instanceof Error ? reason.message : t('skillDetail.loadFailed'))
                }
            }
        }
        void load()
        return () => { cancelled = true }
    }, [content, ctx, error, open, props.skillName, t])

    return (
        <>
            <button
                type="button"
                className={cn('cursor-pointer border-0 bg-transparent p-0 text-inherit', props.className)}
                title={t('skillDetail.open', { name: props.label })}
                aria-label={t('skillDetail.open', { name: props.label })}
                aria-expanded={open}
                data-user-directive-kind={props.dataKind}
                onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setError(null)
                    setOpen(true)
                }}
            >
                {props.children}
            </button>
            <BottomDrawer
                open={open}
                onOpenChange={setOpen}
                title={props.label}
                subtitle="SKILL.md"
                fixedHeight
                desktopDialog
                desktopHeight="calc(100dvh - 3rem)"
                desktopClassName="max-w-3xl"
                bodyClassName="min-h-0 overflow-y-auto px-4 pb-6 pt-2"
                testId="skill-detail-drawer"
            >
                {content === null && error === null ? (
                    <div className="flex min-h-32 items-center justify-center" role="status">
                        <Spinner />
                        <span className="sr-only">{t('skillDetail.loading')}</span>
                    </div>
                ) : error ? (
                    <div className="rounded-2xl border border-red-500/25 bg-red-500/10 p-4 text-sm text-red-700 dark:text-red-200" role="alert">
                        {t('skillDetail.loadFailedWithDetail', { error })}
                    </div>
                ) : (
                    <div className="happy-assistant-message min-w-0 text-[var(--app-fg)]">
                        <Suspense fallback={<div className="flex min-h-32 items-center justify-center"><Spinner /></div>}>
                            <MarkdownRenderer content={getSkillMarkdownBody(content ?? '')} standalone documentPreview />
                        </Suspense>
                    </div>
                )}
            </BottomDrawer>
        </>
    )
}
