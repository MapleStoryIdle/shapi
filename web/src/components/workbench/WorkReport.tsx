import { useMemo, useState } from 'react'
import { BookOpen, Copy, FileText, FolderGit2, Share2, Sparkles } from 'lucide-react'
import type { WorkDay } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { useWorkbenchDraft } from '@/hooks/mutations/useWorkbenchDraft'
import { useTranslation } from '@/lib/use-translation'
import { groupWorkReport, preferredReportSession, recordedReportText, type Audience } from './WorkReportData'
import { SessionJump, WorkError, WorkSection, WorkSessionSelect, fieldClass, hintClass, type WorkSession } from './WorkbenchUI'

const actionClass = 'min-h-10 gap-2'

export function WorkReportActions({ text, title }: { text: string; title: string }) {
    const { t } = useTranslation()
    const [notice, setNotice] = useState<string | null>(null)

    async function publish(kind: 'copy' | 'share') {
        try {
            if (kind === 'copy') {
                await navigator.clipboard.writeText(text)
                setNotice('workbench.report.copied')
            } else {
                await navigator.share({ title, text })
                setNotice(null)
            }
        } catch (error) {
            if (error instanceof Error && error.name === 'AbortError') return
            setNotice(kind === 'copy' ? 'workbench.report.copyFailed' : 'workbench.report.shareFailed')
        }
    }

    return (
        <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className={actionClass} disabled={!text.trim()} onClick={() => void publish('copy')}>
                <Copy size={15} aria-hidden="true" />{t('workbench.report.copy')}
            </Button>
            {typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? (
                <Button type="button" variant="outline" className={actionClass} disabled={!text.trim()} onClick={() => void publish('share')}>
                    <Share2 size={15} aria-hidden="true" />{t('workbench.report.share')}
                </Button>
            ) : null}
            {notice ? <span role="status" className={hintClass}>{t(notice)}</span> : null}
        </div>
    )
}

export function WorkReport({ api, report, day, options, titles }: {
    api: ApiClient
    report: WorkDay
    day: string
    options: WorkSession[]
    titles: ReadonlyMap<string, string>
}) {
    const { t, locale } = useTranslation()
    const [audience, setAudience] = useState<Audience>('personal')
    const [editedReport, setEditedReport] = useState<{ day: string; locale: string; value: string }>()
    const [sourceOverride, setSourceOverride] = useState<string>()
    const source = sourceOverride ?? preferredReportSession(options, report.sessions)
    const sourceAvailable = options.some(({ id }) => id === source)
    const ai = useWorkbenchDraft(api, JSON.stringify([day, source, audience, locale]))
    const projects = useMemo(() => groupWorkReport(report.sessions, options), [report.sessions, options])
    const recorded = useMemo(() => recordedReportText(day, projects, audience, report.truncated, t), [day, projects, audience, report.truncated, t])
    const shareText = editedReport?.day === day && editedReport.locale === locale ? editedReport.value : recorded
    const title = t('workbench.report.title')

    return (
        <WorkSection title={title} action={(
            <div role="group" aria-label={t('workbench.report.version')} className="flex flex-wrap gap-1 rounded-lg bg-[var(--app-subtle-bg)] p-1">
                {(['personal', 'report'] as const).map((version) => {
                    const Icon = version === 'personal' ? BookOpen : FileText
                    return <Button key={version} type="button" size="sm" variant={audience === version ? 'secondary' : 'outline'}
                        aria-pressed={audience === version} className="min-h-9 gap-1.5"
                        onClick={() => setAudience(version)}><Icon size={14} aria-hidden="true" />{t(`workbench.report.${version}`)}</Button>
                })}
            </div>
        )}>
            <details className="border-b border-[var(--app-border)] px-4 py-3">
                <summary className="cursor-pointer rounded text-sm font-medium text-[var(--app-link)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]">
                    {t(ai.pending ? 'workbench.draft.generating' : 'workbench.report.ai')}
                </summary>
                <div className="mt-3 grid gap-3">
                    <WorkSessionSelect label={t('workbench.draft.source')} options={options} value={source} onChange={setSourceOverride} disabled={ai.busy} />
                    <p className={hintClass}>{t('workbench.draft.cost')}</p>
                    <Button type="button" className={`${actionClass} justify-self-start`} disabled={ai.busy || !sourceAvailable || !projects.length}
                        onClick={() => {
                            setSourceOverride(source)
                            void ai.generate({ kind: 'daily', sourceSessionId: source, from: report.from, to: report.to, locale, audience })
                        }}>
                        <Sparkles size={15} aria-hidden="true" />{t(ai.pending ? 'workbench.draft.generating' : 'workbench.draft.generate')}
                    </Button>
                    {ai.draft.error ? <WorkError operation="summary" error={ai.draft.error} sessionId={ai.draft.errorSessionId} /> : null}
                    {ai.draft.text || ai.draft.generated ? (
                        <>
                            <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                                {t('workbench.report.aiResult')}
                                <textarea rows={7} className={`${fieldClass} resize-y`} value={ai.draft.text}
                                    onChange={(event) => ai.edit(event.currentTarget.value)} disabled={ai.pending} />
                            </label>
                            <WorkReportActions key={JSON.stringify([day, audience, source])} title={title} text={ai.draft.text} />
                        </>
                    ) : null}
                </div>
            </details>
            <div className="grid gap-3 p-4">
                {!projects.length ? <p className={hintClass}>{t('workbench.day.empty')}</p> : audience === 'report' ? (
                    <>
                        <textarea rows={12} aria-label={t('workbench.report.report')} className={fieldClass + ' resize-y'}
                            value={shareText} onChange={event => setEditedReport({ day, locale, value: event.currentTarget.value })} />
                        <WorkReportActions key={day} title={title} text={shareText} />
                    </>
                ) : (
                    <>
                        <ul className="grid gap-3">
                            {projects.map((project) => (
                                <li key={project.key} className="min-w-0 rounded-xl border border-[var(--app-border)]">
                                    <div className="grid gap-1 rounded-t-xl bg-[var(--app-subtle-bg)] px-3 py-2">
                                        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold [overflow-wrap:anywhere]">
                                            <FolderGit2 size={16} aria-hidden="true" className="shrink-0 text-[var(--app-link)]" />
                                            {project.name}
                                            {project.machine ? <span className="text-xs font-normal text-[var(--app-hint)]">{project.machine}</span> : null}
                                        </h3>
                                        <p className="text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">{project.path}</p>
                                    </div>
                                    {project.files.length ? (
                                        <details className="border-t border-[var(--app-border)] px-3 py-2">
                                            <summary className="cursor-pointer text-sm font-medium">{t('workbench.report.development')} · {t('workbench.report.fileCount', { n: project.files.length })}</summary>
                                            <ul className="mt-1 grid gap-0.5 font-mono text-xs text-[var(--app-hint)] [overflow-wrap:anywhere]">
                                                {project.files.map((file) => <li key={file}>{file}</li>)}
                                            </ul>
                                        </details>
                                    ) : null}
                                    <ul className="divide-y divide-[var(--app-border)] border-t border-[var(--app-border)]">
                                        {project.sessions.map((session) => (
                                            <li key={session.sessionId} className="grid min-w-0 gap-1.5 px-3 py-2.5">
                                                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-sm [overflow-wrap:anywhere]">
                                                    <SessionJump id={session.sessionId}>{session.title || titles.get(session.sessionId) || t('workbench.openSession')}</SessionJump>
                                                    <span className="text-xs text-[var(--app-hint)]">
                                                        {t('workbench.day.completed', { n: session.completed })}
                                                        {session.failed ? ` · ${t('workbench.day.failed', { n: session.failed })}` : ''}
                                                    </span>
                                                </div>
                                                {session.lastReply ? (
                                                    <details className="group">
                                                        <summary className="cursor-pointer text-sm [overflow-wrap:anywhere]">
                                                            <span className="line-clamp-2 whitespace-pre-line group-open:hidden">{session.lastReply}</span>
                                                            <span className="hidden font-medium group-open:inline">{t('workbench.day.lastReply')}</span>
                                                        </summary>
                                                        <p className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{session.lastReply}</p>
                                                    </details>
                                                ) : null}
                                                {audience === 'personal' && session.lastRequest ? (
                                                    <details>
                                                        <summary className="cursor-pointer text-xs text-[var(--app-hint)]">{t('workbench.day.lastRequest')}</summary>
                                                        <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{session.lastRequest}</p>
                                                    </details>
                                                ) : null}
                                            </li>
                                        ))}
                                    </ul>
                                </li>
                            ))}
                        </ul>
                        {report.truncated ? <p className="text-xs text-amber-800 dark:text-amber-300">{t('workbench.day.truncated')}</p> : null}
                        <p className="text-xs text-[var(--app-hint)]">{t('workbench.report.evidenceLimit')}</p>
                        <WorkReportActions key={audience} title={title} text={recorded} />
                    </>
                )}
            </div>
        </WorkSection>
    )
}
