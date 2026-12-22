import { useId, useState } from 'react'
import { safeStringify } from '@hapi/protocol'
import type { ToolCallBlock } from '@/chat/types'
import type { SessionMetadataSummary } from '@/types/api'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import { useTranslation } from '@/lib/use-translation'
import { getCodexAgentEffectiveConfiguration, getCodexAgentFieldRows, getCodexAgentPrompt } from './codexAgents'
import { getCodexSubagentCardIdentity, getSubagentActivity, getSubagentOutcome, getSubagentTaskName } from './subagentPresentation'
import { DetailCopyButton } from '@/components/ui/DetailCopyButton'
import { TraceSection } from './trace'
import './SubagentDetailView.css'

const TABS = ['activity', 'information'] as const
type Tab = typeof TABS[number]

export function SubagentDetailView(props: { block: ToolCallBlock; metadata: SessionMetadataSummary | null }) {
    const { t } = useTranslation()
    const [tab, setTab] = useState<Tab>('activity')
    const [timelineOpen, setTimelineOpen] = useState(false)
    const id = useId()
    const { tool } = props.block
    const taskName = getSubagentTaskName(props.block)
    const fullPrompt = getCodexAgentPrompt(tool.input) ?? taskName
    const prompt = fullPrompt?.trim() === getCodexSubagentCardIdentity(props.block) ? null : fullPrompt
    const longPrompt = prompt && prompt.length > 300
    const outcome = getSubagentOutcome(props.block)
    const activity = getSubagentActivity(props.block, t)
    const fields = getCodexAgentFieldRows(tool.name, tool.input)
    const configuration = getCodexAgentEffectiveConfiguration(tool.input, props.block.model)
    const rows = fields.filter((row) => !['Agent', 'Target', 'Status', 'Work', 'Model', 'Reasoning'].includes(row.label))
    if (configuration.model) rows.push({ label: 'Model', value: configuration.model })
    if (configuration.reasoningEffort) rows.push({ label: 'Reasoning', value: configuration.reasoningEffort })
    return (
        <div className="subagent-details min-w-0" data-subagent-details>
            <div className="sticky top-0 z-10 bg-[var(--app-dialog-bg)]">
                <ChatDetailTabs tabs={TABS.map((value) => ({ value, label: t(`subagents.tab.${value}`) }))}
                    value={tab} onChange={setTab} idPrefix={id} label={t('subagents.drawerTitle')} />
            </div>
            <div role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`} tabIndex={0} className="subagent-details-panel min-w-0 space-y-3 pt-3">
                {tab === 'activity' ? (
                    <>
                        {prompt ? (
                            <section>
                                <h3 className="subagent-section-title mb-2">{t('execution.subagent.task')}</h3>
                                {longPrompt ? (
                                    <details className="subagent-details-card subagent-prose">
                                        <summary className="cursor-pointer text-sm">{taskName ?? t('execution.subagent.task')}</summary>
                                        <div className="mt-2"><MarkdownRenderer standalone content={prompt} /></div>
                                    </details>
                                ) : <div className="subagent-details-card subagent-prose"><MarkdownRenderer standalone content={prompt} /></div>}
                            </section>
                        ) : null}
                        {outcome || activity || tool.state === 'error' ? (
                            <section>
                                <h3 className="subagent-section-title mb-2">{t(tool.state === 'error'
                                    ? 'execution.subagent.error' : outcome ? 'execution.subagent.result' : 'execution.subagent.activity')}</h3>
                                <div className="subagent-details-card subagent-prose">
                                    <MarkdownRenderer standalone content={outcome ?? activity ?? t('terminal.execution.failed')} />
                                </div>
                            </section>
                        ) : null}
                        {props.block.children.length > 0 ? (
                            <div className="min-w-0 border-t border-[var(--app-divider)]">
                                <button type="button" aria-expanded={timelineOpen} aria-controls={`${id}-timeline`}
                                    onClick={() => setTimelineOpen((open) => !open)}
                                    className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md text-left text-sm font-medium text-[var(--app-hint)] focus-visible:ring-2 focus-visible:ring-[var(--app-link)]">
                                    {t('execution.subagent.timeline')}
                                    <span aria-hidden="true">{timelineOpen ? '⌄' : '›'}</span>
                                </button>
                                <div id={`${id}-timeline`} hidden={!timelineOpen}>
                                    {timelineOpen ? <TraceSection block={props.block} metadata={props.metadata} layout="drawer" /> : null}
                                </div>
                            </div>
                        ) : !prompt && !outcome && !activity ? (
                            <p className="subagent-empty">{t('subagents.noLoadedEvents')}</p>
                        ) : null}
                    </>
                ) : (
                    <>
                        <section>
                            <h3 className="subagent-section-title mb-2">{t('execution.subagent.details')}</h3>
                            <dl className="subagent-details-card subagent-properties">
                                {rows.map((row) => (
                                    <div key={row.label} className="subagent-property">
                                        <dt className="text-[var(--app-hint)]">{t(`subagents.field.${row.label}`)}</dt>
                                        <dd className="flex min-w-0 items-start gap-1 text-[var(--app-fg)]"><span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{row.value}</span>{row.value.length > 32 ? <DetailCopyButton iconOnly value={row.value} label={`${t('code.copy')} ${t(`subagents.field.${row.label}`)}`} /> : null}</dd>
                                    </div>
                                ))}
                                <div className="subagent-property">
                                    <dt className="text-[var(--app-hint)]">{t('subagents.startedAt')}</dt>
                                    <dd className="text-[var(--app-fg)]">{new Date(tool.startedAt ?? tool.createdAt).toLocaleString()}</dd>
                                </div>
                            </dl>
                        </section>
                        <details className="subagent-details-card subagent-raw">
                            <summary className="min-h-11 cursor-pointer py-2.5 text-sm text-[var(--app-hint)]">{t('subagents.rawData')}</summary>
                            <pre className="mt-2 whitespace-pre-wrap break-all text-xs text-[var(--app-fg)]">{safeStringify({ input: tool.input, result: tool.result })}</pre>
                        </details>
                    </>
                )}
            </div>
        </div>
    )
}
