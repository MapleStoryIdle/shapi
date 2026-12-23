import type { CliPluginSummary } from '@hapi/protocol/schemas'
import { useTranslation } from '@/lib/use-translation'

export function IndexNote({ status }: { status: NonNullable<CliPluginSummary['indexStatus']> }) {
    const { locale } = useTranslation()
    const zh = locale === 'zh-CN'
    const time = new Date(status.checkedAt)
    return <span className="block truncate text-xs text-[var(--app-hint)]" title={time.toLocaleString(locale)}>
        {zh ? '索引 ' + status.count + ' 项' : status.count + ' indexed'} · {time.toLocaleString(locale, {
            month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
        })}
        {!!status.added.length && <span className="block truncate text-[var(--app-link)]" title={status.added.join(', ')}>
            {zh ? '新增 ' : 'New '}{status.added.join(zh ? '、' : ', ')}
        </span>}
    </span>
}
