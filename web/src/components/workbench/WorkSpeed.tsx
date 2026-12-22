import { MetricBar } from '@/components/ui/MetricCharts'
import { useMemo, useState } from 'react'
import type { WorkDay } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'
import { hintClass, WorkSection } from './WorkbenchUI'
import { formatSpeedDuration, summarizeWorkSpeed } from './work-speed'

export function WorkSpeed({ samples }: { samples: WorkDay['samples'] }) {
    const { t, locale } = useTranslation()
    const models = useMemo(() => summarizeWorkSpeed(samples), [samples])
    const count = new Intl.NumberFormat(locale)
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
    const metrics = ['totalMs', 'firstReplyMs', 'queueMs', 'completion'] as const
    const [metric, select] = useState<typeof metrics[number]>('totalMs')
    const labels = {
        totalMs: t('workbench.speed.averageTotal'), firstReplyMs: t('workbench.speed.averageFirst'),
        queueMs: t('workbench.speed.averageQueue'), completion: t('workbench.speed.completion')
    }
    const max = metric === 'completion' ? 1 : models.reduce((peak, model) => Math.max(peak, model[metric] ?? 0), 0)
    return (
        <WorkSection title={t('workbench.day.speed')} action={models.length > 0 &&
            <select className="min-h-10 max-w-full bg-transparent text-sm text-[var(--app-link)]"
                aria-label={t('workbench.day.speed')} value={metric} onChange={event => {
                    const selected = metrics.find(key => key === event.target.value)
                    if (selected) select(selected)
                }}>
                {metrics.map(key => <option key={key} value={key}>{labels[key]}</option>)}
            </select>}>
            {models.length ? (
                <ul className="grid gap-4 p-4 text-sm tabular-nums" aria-label={labels[metric]}>
                    {models.map(model => {
                        const rate = model.completed / model.count
                        const value = metric === 'completion' ? rate : model[metric]
                        return <li key={model.model ?? ''} className="grid gap-1.5">
                            <div className="flex items-center justify-between gap-3">
                                <strong className="min-w-0 break-all font-medium">{model.model ?? t('workbench.speed.unknownModel')}</strong>
                                <span className="shrink-0">{metric === 'completion' ? percent.format(rate) : formatSpeedDuration(locale, value)}</span>
                            </div>
                            {value !== null && <MetricBar value={value} max={max} color={metric === 'completion' ? 'bg-teal-500' : 'bg-sky-500'} />}
                            <div className="text-xs text-[var(--app-hint)]">
                                {t('workbench.speed.samples', { n: count.format(model.count) })}
                                {metric !== 'completion' && ' · ' + labels.completion + ' ' + percent.format(rate)}
                            </div>
                        </li>
                    })}
                </ul>
            ) : <p className={`${hintClass} px-4 py-3`}>{t('workbench.speed.empty')}</p>}
        </WorkSection>
    )
}
