import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
    DwsDocumentReadRequestSchema, DwsDocumentReadResultSchema, ProjectCommandSchema,
    type DwsDocumentReadResult, type Project, type ProjectCommand
} from '@hapi/protocol/schemas'
import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/button'
import { useAppContext } from '@/lib/app-context'
import { randomId } from '@/lib/randomId'
import { useCopy } from './copy'

export type IntakeProps = {
    project: Project; busy: boolean; send: (input: ProjectCommand) => void
}

const excerptLimit = 2400
const previewLimit = 48_000
const draftLimit = excerptLimit + 1600 + 120 + 2
type Issue = DwsDocumentReadResult['state'] | 'empty' | 'connection' | 'url'
type Preview = { text: string; partial: boolean; documentText?: string; url: string; password?: string }

function intakeText(text: string) {
    return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim()
}

export function DwsIntake(props: IntakeProps) {
    const { api } = useAppContext()
    const { cn } = useCopy()
    const [url, setUrl] = useState('')
    const [password, setPassword] = useState('')
    const [reading, setReading] = useState(false)
    const [source, setSource] = useState<Preview>()
    const [issue, setIssue] = useState<Issue>()
    const [selectionError, setSelectionError] = useState('')
    const [excerpt, setExcerpt] = useState('')
    const revision = useRef(0)
    const pending = useRef<AbortController | null>(null)
    const viewer = useRef<HTMLTextAreaElement>(null)
    useEffect(() => () => { revision.current++; pending.current?.abort() }, [])

    function clear() {
        revision.current++
        pending.current?.abort()
        setSource(undefined)
        setIssue(undefined)
        setExcerpt('')
        setSelectionError('')
    }

    async function read() {
        if (pending.current || props.busy) return
        clear()
        const input = DwsDocumentReadRequestSchema.safeParse({ url: url.trim(), password: password || undefined })
        if (!input.success) { setIssue('url'); return }
        const requested = revision.current
        const controller = new AbortController()
        pending.current = controller
        setReading(true)
        setPassword('')
        try {
            const reply = DwsDocumentReadResultSchema.parse(await api.readDwsDocument(props.project.machineId, input.data, {
                signal: controller.signal, retryUnauthorized: false
            }))
            if (requested !== revision.current) return
            if (reply.url !== undefined && reply.url !== input.data.url) { setIssue('connection'); return }
            if (reply.state !== 'ok' && reply.state !== 'partial') { setIssue(reply.state); return }
            const content = intakeText(reply.content ?? '')
            if (!content) { setIssue('empty'); return }
            setSource({
                text: content.slice(0, previewLimit), partial: reply.state === 'partial' || content.length > previewLimit,
                // Only keep full text for the paste guard if it could fit across the submitted fields.
                documentText: reply.state === 'ok' && content.length <= draftLimit ? content : undefined,
                url: input.data.url, password: input.data.password
            })
        } catch (error) {
            if (requested === revision.current) setIssue(error instanceof ApiError && [401, 403, 404].includes(error.status)
                ? 'unavailable' : 'connection')
        } finally {
            pending.current = null
            setReading(false)
        }
    }

    function choose() {
        if (!viewer.current) return
        const { selectionStart, selectionEnd, value } = viewer.current
        const selected = value.slice(selectionStart, selectionEnd).trim()
        if (selected.length > excerptLimit) {
            setSelectionError(cn ? '请选择不超过 2400 字符的摘录。' : 'Select at most 2,400 characters.')
            return
        }
        if (!selected) { setSelectionError(cn ? '请先在预览里选中文字。' : 'Select text in the preview first.'); return }
        setExcerpt(selected)
        setSelectionError('')
    }

    const messages: Partial<Record<Issue, string>> = {
        offline: cn ? 'Runner 不在线。' : 'Runner is offline.',
        upgrade: cn ? '当前 Runner 不支持读取，请手动升级。' : 'This Runner cannot read documents. Upgrade it manually.',
        unavailable: cn ? '无法读取，请检查 Runner 的 DWS 登录和文档权限。' : 'Could not read the document. Check the Runner’s DWS login and document access.',
        connection: cn ? '连接失败或返回异常，请检查登录与 Runner 连接。' : 'Connection failed or the response was invalid. Check your sign-in and Runner connection.',
        empty: cn ? '没有可摘录的文本。' : 'No text to excerpt.',
        url: cn ? '请输入有效的文档链接。' : 'Enter a valid document URL.'
    }
    return <>
        <form className="pm-form" onSubmit={e => { e.preventDefault(); void read() }}>
            <label>{cn ? '文档链接' : 'Document URL'}
                <input type="url" className="pm-field" required value={url} disabled={props.busy} maxLength={2048}
                    onChange={e => { setUrl(e.target.value); setPassword(''); clear() }} />
            </label>
            <label>{cn ? '访问密码（选填）' : 'Access password (optional)'}
                <input type="password" className="pm-field" autoComplete="off" value={password} disabled={props.busy}
                    maxLength={512} onChange={e => { setPassword(e.target.value); clear() }} />
            </label>
            <Button variant="outline" disabled={props.busy || reading || !url.trim()}>
                {reading ? cn ? '读取中…' : 'Reading…' : cn ? '用 Runner 读取' : 'Read on Runner'}
            </Button>
        </form>
        {issue && <p className="pm-danger text-sm" role="alert">{messages[issue]}</p>}
        {source && <>
            {source.partial && <p className="pm-muted text-sm" role="status">{cn ? '仅预览文档开头（最多 48,000 字符）。' : 'Partial preview: up to the first 48,000 characters.'}</p>}
            <label className="pm-form">{cn ? '文档预览' : 'Document preview'}
                <textarea ref={viewer} rows={7} className="pm-field w-full" value={source.text} readOnly />
            </label>
            <Button type="button" variant="outline" disabled={props.busy} onClick={choose}>
                {cn ? '使用所选文字' : 'Use selected text'}
            </Button>
            {selectionError && <p className="pm-danger text-sm" role="alert">{selectionError}</p>}
            <PilotTicket {...props} source={source} excerpt={excerpt} setExcerpt={setExcerpt} />
        </>}
    </>
}

export function LogsIntake(props: IntakeProps) {
    const { cn } = useCopy()
    return <>
        <p className="pm-muted text-sm">{cn ? '填写已有授权的排障结论（如来自 logs/search），不要贴原始日志或凭据。'
            : 'Use an authorized finding from logs/search or your usual tools. Do not paste raw logs or credentials.'}</p>
        <PilotTicket {...props} />
    </>
}

function PilotTicket({ project, busy, send, source, excerpt, setExcerpt }: IntakeProps & {
    source?: Preview; excerpt?: string; setExcerpt?: (value: string) => void
}) {
    const { cn } = useCopy()
    const [eventId] = useState(randomId)
    const [error, setError] = useState('')
    return <form className="pm-form" aria-label={cn ? '收件箱草稿' : 'Inbox draft'} onSubmit={e => {
        e.preventDefault()
        if (busy) return
        const fields = new FormData(e.currentTarget)
        const text = (name: string) => intakeText(String(fields.get(name) ?? ''))
        const title = text('title'), content = text('content'), tests = text('tests')
        const parsed = ProjectCommandSchema.safeParse({
            op: 'input', sourceSessionId: project.sourceSessionId, input: {
                eventId, title, content, tests, kind: source ? 'requirement' : 'bug',
                source: source ? { kind: 'dws', partial: source.partial } : { kind: 'logs', reproduction: text('reproduction') }
            }
        })
        if (!parsed.success) {
            setError(cn ? '请填写所有字段。字符上限：标题 120，描述 2400，复现 1000，验收 1600。'
                : 'Fill in all fields. Character limits: title 120, description 2,400, reproduction 1,000, acceptance 1,600.')
            return
        }
        const draft = [title, content, tests].join('\n')
        if (source && [source.url, source.password, source.documentText].some(value => value && draft.includes(value))) {
            setError(cn ? '请仅提交摘录或摘要，不要提交全文、链接或密码。' : 'Submit an excerpt or summary, not the full document, link or password.')
            return
        }
        setError('')
        send(parsed.data)
    }}>
        <IntakeField name="title" label={cn ? '标题' : 'Title'} busy={busy} />
        <IntakeField name="content" label={source ? cn ? '文档摘录或摘要' : 'Document excerpt or summary' : cn ? '排障结论' : 'Log finding'} busy={busy}>
            {source && <textarea className="pm-field" name="content" rows={4} required value={excerpt} disabled={busy}
                onChange={e => setExcerpt?.(e.target.value)} />}
        </IntakeField>
        {!source && <IntakeField name="reproduction" label={cn ? '复现条件和步骤' : 'Reproduction conditions and steps'} busy={busy} rows={3} />}
        <IntakeField name="tests" label={cn ? '验收要求' : 'Acceptance criteria'} busy={busy} rows={3} />
        {error && <p className="pm-danger text-sm" role="alert">{error}</p>}
        <Button disabled={busy}>{cn ? '加入收件箱' : 'Add to inbox'}</Button>
    </form>
}

function IntakeField({ name, label, busy, rows, children }: {
    name: string; label: string; busy: boolean; rows?: number; children?: ReactNode
}) {
    return <label>{label}{children ?? (rows
        ? <textarea className="pm-field" required name={name} rows={rows} disabled={busy} />
        : <input className="pm-field" required name={name} disabled={busy} />)}
    </label>
}
