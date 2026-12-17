import { useMemo } from 'react'
import type { WorkDay } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'
import { hintClass, WorkSection } from './WorkbenchUI'
import { formatSpeedDuration, summarizeWorkSpeed } from './work-speed'

export function WorkSpeed({ samples }: { samples: WorkDay['samples'] }) {
    const { t, locale } = useTranslation()
    const models = useMemo(() => summarizeWorkSpeed(samples), [samples])
    const count = new Intl.NumberFormat(locale)
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
    return (
        <WorkSection title={t('workbench.day.speed')}>
            {models.length ? (
                <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                        <thead className="text-xs text-[var(--app-hint)]">
                            <tr>
                                <th scope="col" className="px-4 py-2.5 font-medium">{t('workbench.speed.configuredModel')}</th>
                                <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">{t('workbench.speed.averageQueue')}</th>
                                <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">{t('workbench.speed.averageFirst')}</th>
                                <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">{t('workbench.speed.averageTotal')}</th>
                                <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">{t('workbench.speed.completion')}</th>
                                <th scope="col" className="whitespace-nowrap px-4 py-2.5 font-medium">{t('workbench.speed.samples')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {models.map((model) => (
                                <tr key={model.model ?? ''} className="border-t border-[var(--app-border)] tabular-nums">
                                    <th scope="row" className="max-w-52 break-all px-4 py-2.5 font-medium">{model.model ?? t('workbench.speed.unknownModel')}</th>
                                    <td className="whitespace-nowrap px-3 py-2.5">{formatSpeedDuration(locale, model.queueMs)}</td>
                                    <td className="whitespace-nowrap px-3 py-2.5">{formatSpeedDuration(locale, model.firstReplyMs)}</td>
                                    <td className="whitespace-nowrap px-3 py-2.5">{formatSpeedDuration(locale, model.totalMs)}</td>
                                    <td className="whitespace-nowrap px-3 py-2.5">{percent.format(model.completed / model.count)}</td>
                                    <td className="whitespace-nowrap px-4 py-2.5">{count.format(model.count)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : <p className={`${hintClass} px-4 py-3`}>{t('workbench.speed.empty')}</p>}
        </WorkSection>
    )
}
