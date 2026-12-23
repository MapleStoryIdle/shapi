import { useState } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { useZenTao } from '@/hooks/queries/useZenTao'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { AssignBug, type Labels, type Send } from './AssignBug'

export default function SessionBinding({ sessionId, close }: { sessionId: string, close: () => void }) {
    const { locale } = useTranslation()
    const l: Labels = (zh, en) => locale === 'zh-CN' ? zh : en
    const { query, command } = useZenTao()
    const [notice, setNotice] = useState('')
    const fail = () => setNotice(l('保存失败。请检查会话和规则后重试。', 'Check the session and rules, then retry.'))
    const send: Send = (input, done) => command.mutate(input, {
        onSuccess: result => result.kind === 'ok' ? done?.(result) : fail(), onError: fail
    })
    if (!query.data?.enabled || !query.data.profile) return <BottomDrawer open onOpenChange={open => !open && close()}
        title={l('关联禅道需求', 'Link ZenTao story')} desktopDialog>
        <p>{query.isLoading ? '…' : query.isError ? l('无法读取禅道配置', 'Could not load ZenTao settings')
            : l('请先在插件中心连接并启用禅道。', 'Connect and enable ZenTao in Plugins first.')}</p>
    </BottomDrawer>
    return <AssignBug data={query.data} fixedSession={sessionId} busy={command.isPending} notice={notice} l={l} send={send} close={close} />
}
