import { useNavigate, useSearch } from '@tanstack/react-router'
import { SessionToolPage } from '@/components/SessionToolPage'
import { DailyBrief } from '@/components/workbench/DailyBrief'
import { WorkbenchDaily } from '@/components/workbench/WorkbenchDaily'
import { useWorkbenchSources } from '@/hooks/queries/useWorkbench'
import { useLocalDayKey } from '@/hooks/useLocalDayKey'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { getWorkbenchScope, workDayRange } from '@/lib/workbench'

export default function DailyPage() {
    const { api, baseUrl, token } = useAppContext()
    const scope = getWorkbenchScope(baseUrl, token)
    const { t } = useTranslation()
    const navigate = useNavigate()
    const search = useSearch({ from: '/daily' })
    const today = useLocalDayKey()
    const date = search.date && search.date <= today && search.date >= '1970-01-02' ? search.date : today
    const { titles, draftOptions } = useWorkbenchSources(api)

    return (
        <SessionToolPage key={scope} title={t('workbench.tab.daily')} plain>
            <DailyBrief>
                <WorkbenchDaily api={api} scope={scope} visible range={workDayRange(date)!} titles={titles} options={draftOptions}
                    day={date} today={today} onDateChange={value => void navigate({
                        to: '/daily', search: { date: value === today ? undefined : value }, state: true, replace: true
                    })} />
            </DailyBrief>
        </SessionToolPage>
    )
}
