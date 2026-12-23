import { StatusLabel } from '@/components/ui/StatusLabel'
import { ErrorNotice } from '@/components/ui/Feedback'
import { field, primary as button } from '@/components/ui/FormControls'
import { useState } from 'react'
import { DwsDocumentReadResultSchema, type DwsDocumentReadResult } from '@hapi/protocol/schemas'
import { PluginPage, pluginPanel } from '@/components/PluginLayout'
import { BriefSettingsForm } from '@/components/workbench/BriefSettings'
import { RunnerSelect } from '@/components/RunnerSelect'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

export function DocumentReader() {
    const { api } = useAppContext()
    const { machines, isLoading } = useMachines(api, true)
    const { locale } = useTranslation()
    const [selected, setSelected] = useState('')
    const online = machines.filter(machine => machine.active)
    const machine = selected ? online.find(m => m.id === selected)?.id ?? '' : online.length === 1 ? online[0].id : ''
    const l = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
    return <section className={pluginPanel + ' space-y-3 p-4'}>
        <h2 className="text-sm font-medium">{l('读取钉钉文档', 'Read a DingTalk document')}</h2>
        <RunnerSelect machines={online} value={machine} onChange={setSelected} loading={isLoading} disabled={!online.length}
            label={l('读取设备', 'Reading Runner')} empty={!online.length ? l('暂无在线 Runner', 'No online Runner') : undefined} />
        {machine && <DocumentForm key={machine} machine={machine} />}
    </section>
}

function DocumentForm({ machine }: { machine: string }) {
    const { api } = useAppContext()
    const { locale } = useTranslation()
    const l = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
    const [url, setUrl] = useState('')
    const [password, setPassword] = useState('')
    const [result, setResult] = useState<DwsDocumentReadResult>()
    const [busy, setBusy] = useState(false)
    const read = async () => {
        if (!machine || !url.trim()) return
        setBusy(true)
        setPassword('')
        setResult(undefined)
        try {
            const value = await api.readDwsDocument(machine, { url: url.trim(), ...(password ? { password } : {}) })
            setResult(DwsDocumentReadResultSchema.parse(value))
        } catch {
            setResult({ state: 'unavailable', url: url.trim() })
        } finally {
            setBusy(false)
        }
    }
    const status = result?.state === 'ok' ? l('已读取', 'Ready')
        : result?.state === 'partial' ? l('文档太长，只显示前面一部分', 'Document is too long; showing the beginning')
            : result?.state === 'offline' ? l('Runner 不在线', 'Runner is offline')
                : result?.state === 'upgrade' ? l('请先升级 Runner', 'Upgrade the Runner first')
                    : result ? l('读取失败，请检查 DWS 登录和文档权限', 'Could not read it; check DWS login and document access') : ''
    return <>
        <input className={field} disabled={busy} type="url" inputMode="url" maxLength={2048} value={url}
            onChange={event => { setUrl(event.target.value); setPassword(''); setResult(undefined) }} placeholder="https://alidocs.dingtalk.com/..."
            aria-label={l('文档链接', 'Document URL')} />
        <input className={field} type="password" disabled={busy || !machine || !url.trim()} maxLength={512} value={password}
            onChange={event => { setPassword(event.target.value); setResult(undefined) }} placeholder={l('访问密码（可选）', 'Access password (optional)')}
            aria-label={l('访问密码（可选）', 'Access password (optional)')} />
        <button type="button" className={button} disabled={!machine || !url.trim() || busy} onClick={() => void read()}>
            {busy ? l('读取中…', 'Reading…') : l('读取全文', 'Read document')}
        </button>
        {result && (result.state === 'ok' || result.state === 'partial'
            ? <div role="status"><StatusLabel tone={result.state === 'ok' ? 'success' : 'warning'}>{status}</StatusLabel></div>
            : <ErrorNotice>{status}</ErrorNotice>)}
        {result?.title && <h3 className="text-base font-medium [overflow-wrap:anywhere]">{result.title}</h3>}
        {result?.content !== undefined && <pre className="max-h-[60vh] overflow-auto select-text whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl bg-[var(--app-secondary-bg)] p-3 text-sm leading-6">
            {result.content}
        </pre>}
    </>
}

export default function DwsPluginPage() {
    const { t } = useTranslation()
    return <PluginPage title={t('plugins.dws')}>
        <section className={pluginPanel + ' px-4 py-2'}>
            <BriefSettingsForm plugin />
        </section>
        <DocumentReader />
    </PluginPage>
}
