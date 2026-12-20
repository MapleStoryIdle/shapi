import { useMachineGitBranch } from '@/hooks/queries/useGitBranch'
import { useAppContext } from '@/lib/app-context'
import { useZenCatalog } from '@/hooks/queries/useZenTao'
import { Check, GitBranch } from 'lucide-react'
import { useState } from 'react'
import { DEFAULT_TEST_BRANCH, ZenFlowSchema, ZenRoutesSchema, zenRulesFor, zenSaveRule, type ZenRule, type ZenBug, type ZenCard, type ZenCommand, type ZenDashboard, type ZenResponse } from '@hapi/protocol/schemas'
import { BottomDrawer } from '@/components/ui/BottomDrawer'

export type Labels = (zh: string, en: string) => string
export type Send = (input: ZenCommand, done?: (result: ZenResponse) => void) => void
export type Job = ZenDashboard['jobs'][number]
export type Card = Omit<ZenCard, 'opened'> & { opened?: number }
export const liveJob = (j: Job) => ['queued', 'approval', 'running'].includes(j.state)
export const action = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-medium text-[var(--app-link)] disabled:opacity-40'
export const highlighted = action + ' bg-[color-mix(in_srgb,var(--app-link)_9%,transparent)]'
export const muted = 'text-[13px] text-[var(--app-hint)]'

export const field = 'min-h-11 w-full min-w-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 text-base'
export const primary = 'min-h-12 w-full rounded-xl bg-[var(--app-link)] px-3 font-medium text-white disabled:opacity-40'
type Scope = 'bug' | 'story' | 'product' | 'default'
type Target = ZenDashboard['targets'][number]
export type EditorProps = {
    data: ZenDashboard, l: Labels, send: Send, close: () => void, busy: boolean, notice: string,
    bug?: ZenBug, index?: number, fixedSession?: string
}

function Picker({ label, options, value, onChange, l, pageSize }: {
    label: string, options: { id: number, name: string }[], value: number, onChange: (id: number) => void, l: Labels, pageSize?: number
}) {
    const [text, set] = useState('')
    const [page, setPage] = useState(1)
    const query = text.trim().toLowerCase()
    const list = query ? options.filter(v => ('#' + v.id + ' ' + v.name).toLowerCase().includes(query)) : options
    const pages = pageSize ? Math.max(1, Math.ceil(list.length / pageSize)) : 1
    const current = Math.min(page, pages)
    const visible = pageSize ? list.slice((current - 1) * pageSize, current * pageSize) : list
    return <div className="space-y-1">
        <label className={muted}>{label}</label>
        {value ? <button className={field + ' flex items-center gap-2 text-left'} onClick={() => { onChange(0); set('') }}>
            <span className="min-w-0 flex-1 truncate">{options.find(o => o.id === value)?.name} #{value}</span>×
        </button> : <>
            <input className={field} value={text} placeholder={l('搜索', 'Search ') + label} onChange={e => { set(e.target.value); setPage(1) }} />
            <div className={pageSize ? '' : 'app-scroll-y max-h-36'}>
                {visible.map(v => <button className="block min-h-10 w-full px-2 text-left text-sm hover:bg-[var(--app-secondary-bg)]"
                    key={v.id} onClick={() => onChange(v.id)}>{v.name} <span className={muted}>#{v.id}</span></button>)}
                {!list.length && <span className={muted}>{l('暂无匹配项', 'No matches')}</span>}
            </div>
            {pages > 1 && <div className="flex items-center justify-between">
                <button className={action} disabled={current === 1} onClick={() => setPage(current - 1)}>{l('上一页', 'Previous')}</button>
                <span className={muted}>{current} / {pages}</span>
                <button className={action} disabled={current === pages} onClick={() => setPage(current + 1)}>{l('下一页', 'Next')}</button>
            </div>}
        </>}
    </div>
}

export function AssignBug(props: EditorProps) {
    const { data, bug, index, l, busy, close, notice, fixedSession } = props
    // Do not overwrite another editor's updates when the dashboard polls while the sheet is open.
    const [snapshot] = useState(data)
    const { routes, revision } = snapshot
    const edit = index == null ? undefined : routes.rules[index]
    const [scope, setScope] = useState<Scope>(bug ? 'bug' : edit ? edit.story ? 'story' : edit.product ? 'product' : 'default' : 'story')
    const [product, setProduct] = useState(bug?.product ?? edit?.product ?? 0)
    const [story, setStory] = useState(bug?.story ?? edit?.story ?? 0)
    const [keyword, setKeyword] = useState(edit?.keyword ?? '')
    const [filter, setFilter] = useState('')
    const [auto, setAuto] = useState(edit?.auto ?? false)
    const products = useZenCatalog(snapshot, undefined, scope === 'product' || !bug && scope === 'story')
    const stories = useZenCatalog(snapshot, product, scope === 'story' && !!product)
    const catalog = scope === 'story' && !!product ? stories : products
    const scopeId = scope === 'story' ? story : product
    const label = scope === 'default' ? l('全部产品', 'All products') : scope === 'bug' ? 'Bug #' + bug?.id
        : catalog.data?.items.find(v => v.id === scopeId)?.name || (scope === 'story' ? l('需求', 'Story') : l('产品', 'Product')) + ' #' + scopeId
    const [name, setName] = useState(edit?.name)
    const match = bug ? zenRulesFor(routes, bug) : []
    const job = bug && data.jobs.find(j => j.bug.id === bug.id)
    const counts = new Map<string, number>()
    if (!fixedSession) for (const j of data.jobs) {
        if (j.sessionId && liveJob(j)) counts.set(j.sessionId, (counts.get(j.sessionId) ?? 0) + 1)
    }
    const candidates = data.targets.filter(t => fixedSession ? t.id === fixedSession : !bug || !t.linkOnly)
    const options = candidates.map(t => {
        const rule = match.find(r => r.sessionId === t.id)
        const rank = rule ? match.indexOf(rule) : match.length
        const count = counts.get(t.id) ?? 0
        return { ...t, rule, rank, count }
    }).sort((a, b) => a.rank - b.rank)
    const [id, select] = useState(() => fixedSession ?? edit?.sessionId ?? (bug ? options.find(t => t.id === job?.sessionId)?.id ??
        options.find(t => t.rule)?.id ?? options.find(t => !t.writable)?.id ?? options[0]?.id : undefined))
    const visible = options.filter(t => (t.title + ' ' + t.id).toLowerCase().includes(filter.trim().toLowerCase()))
    const target = visible.find(t => t.id === id)
    const problem = !data.enabled ? l('插件已停用', 'Plugin disabled')
        : data.revision !== revision ? l('规则已变化，请关闭后重新打开。', 'Rules changed. Reopen this sheet.')
        : bug && bug.status !== 'active' ? l('Bug 已不再激活，请刷新。', 'No longer active. Refresh the list.')
        : bug && job && liveJob(job) ? l('此 Bug 已在处理队列中。', 'Already in the queue.')
        : bug && !routes.assignees.includes(bug.assignedTo) ? l('当前指派人不在监听范围。', 'Assignee is outside the routing scope.')
        : !options.length ? bug ? l('暂无可处理 Bug 的会话。', 'No sessions available to process bugs.')
            : l('暂无可关联的受管 Codex 会话。', 'No managed Codex session available to link.') : ''
    const scopes = { bug: l('仅当前 Bug', 'Only this bug'), story: l('当前需求', 'Story'),
        product: fixedSession ? l('单个产品', 'One product') : l('整个产品', 'Product'), default: l('全部产品', 'All products') }
    const allowed: Scope[] = bug ? bug.story ? ['bug', 'story', 'product'] : ['bug', 'product']
        : ['story', 'product', 'default']
    const unavailable = !bug && (scope !== 'default' && !product || scope === 'story' && !story)
    return <BottomDrawer open onOpenChange={open => { if (!open && !busy) close() }} busy={busy}
        title={bug ? l('分配会话', 'Assign session') : fixedSession ? l('关联禅道需求', 'Link ZenTao story')
            : edit ? l('编辑规则', 'Edit rule') : l('添加规则', 'Add rule')} desktopDialog inputDialog>
        <div className="space-y-3 px-1 pb-3 [overflow-wrap:anywhere]">
            {bug && <div><div className={muted}>#{bug.id} · {bug.assignedTo}</div><h3 className="mt-1 font-semibold">{bug.title}</h3></div>}
            {problem ? <p className={muted}>{problem}</p> : <>
                {fixedSession ? <strong className="block truncate">{target?.title}</strong> : <>
                    <p className={muted}>{l('处理会话', 'Target session')}</p>
                    {options.length > 6 && <input type="search" placeholder={l('搜索会话', 'Search sessions')}
                        className={field} value={filter} onChange={e => setFilter(e.target.value)} />}
                    <div className="app-scroll-y max-h-[24dvh] space-y-1.5">
                        {visible.map(t => <button key={t.id} aria-pressed={t.id === id} onClick={() => { select(t.id); setAuto(false) }}
                            className={'flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left ' + (t.id === id
                                ? 'border-[var(--app-link)] bg-[color-mix(in_srgb,var(--app-link)_5%,transparent)]' : 'border-[var(--app-border)]')}>
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium">{t.title}</span>
                                <span className={'block truncate ' + muted}>
                                    {t.rule && <span className="text-[var(--app-link)]">{t.rule.name} · </span>}
                                    {t.linkOnly ? l('仅关联', 'Link only') : t.writable ? l('完整处理', 'Full workflow') : l('只读分析', 'Read only')}
                                    {t.count ? ' · ' + t.count + l(' 个任务', ' tasks') : ''} · {t.id.slice(0, 8)}
                                </span>
                            </span>
                            {t.id === id && <Check size={18} className="text-[var(--app-link)]" />}
                        </button>)}
                        {!visible.length && <p className={muted}>{l('未找到会话', 'No sessions found')}</p>}
                    </div>
                </>}
                <div className="flex rounded-xl bg-[var(--app-secondary-bg)] p-1">
                    {allowed.map(k => <button key={k} aria-pressed={k === scope} onClick={() => {
                        if (scope === k) return
                        setScope(k); setName(undefined); setAuto(false)
                    }} className={'min-h-10 flex-1 rounded-lg text-sm ' + (k === scope ? 'bg-[var(--app-bg)] font-medium text-[var(--app-link)] shadow-sm' : '')}>
                        {scopes[k]}</button>)}
                </div>
                {bug && scope !== 'bug' && <p className={muted}>{label} · {l('仅将当前 Bug 入队，规则用于后续事件', 'Only this bug enters the queue now')}</p>}
                {!bug && scope !== 'default' && <>
                    <Picker label={l('产品', 'product')} value={product} l={l} options={products.data?.items ?? []} pageSize={5}
                        onChange={v => { setProduct(v); setStory(0); setName(undefined) }} />
                    {scope === 'story' && !!product && <Picker label={l('需求', 'story')} value={story} l={l}
                        options={stories.data?.items ?? []} onChange={v => { setStory(v); setName(undefined) }} />}
                </>}
                {scope !== 'bug' && scope !== 'default' && (catalog.isFetching
                    ? <p className={muted}>{l('正在读取禅道…', 'Loading…')}</p>
                    : catalog.isError || catalog.data?.partial
                        ? <button className={action} onClick={() => void catalog.refetch()}>
                            {l('目录不完整，点击重试', 'Incomplete catalog · Retry')}</button> : null)}
                {target && <SessionSetup key={target.id + scope} {...props} data={snapshot} target={target}
                    existing={edit?.sessionId === target.id ? edit : scope === 'bug' ? target.rule : undefined}
                    scope={scope} auto={auto} setAuto={setAuto} product={scope === 'default' ? null : product} story={scope === 'story' ? story : null}
                    name={(name ?? label).slice(0, 100)} setName={setName} keyword={keyword} setKeyword={setKeyword}
                    unavailable={unavailable || catalog.isFetching && scope !== 'bug' && scope !== 'default'} />}
                {!target && <p className={muted}>{l('请选择处理会话', 'Choose a session')}</p>}
                {notice && !target && <p role="alert" className="text-sm text-red-500">{notice}</p>}
            </>}
        </div>
    </BottomDrawer>
}

type Setup = EditorProps & {
    target: Target, existing?: ZenRule, scope: Scope, auto: boolean, setAuto: (v: boolean) => void, product: number | null, story: number | null,
    name: string, setName: (v: string) => void, keyword: string, setKeyword: (v: string) => void, unavailable: boolean
}

function SessionSetup(props: Setup) {
    const { data, l, target, existing, scope, product, story, name, keyword, index, bug, close, send } = props
    const { api } = useAppContext()
    const { routes, revision } = data
    const sessionId = target.id
    const fixed = scope === 'bug' && !!existing
    const preset = existing ?? routes.presets?.find(p => p.sessionId === sessionId) ??
        routes.rules.find(r => r.sessionId === sessionId && !!r.flow === !!target.writable)
    const saved = preset?.flow
    const canLink = !bug && !!target.writable
    const [manualLink, setManualLink] = useState(props.fixedSession ? !saved || scope === 'default' : !!existing && !saved)
    const linkOnly = target.linkOnly || (canLink && manualLink)
    const auto = !linkOnly && props.auto
    const [automatic, setAutomatic] = useState(!bug && existing?.flow?.mode === 'auto')
    const [skill, setSkill] = useState<ZenRule['skill']>(preset?.skill ?? (target.writable ? 'bc-analysis' : 'analysis'))
    const [model, setModel] = useState(saved?.model ?? routes.model ?? 'gpt-5.6-sol')
    const [path, setPath] = useState(saved?.repo)
    const [branch, setBranch] = useState(saved?.branch)
    const [testBranch, setTestBranch] = useState(saved?.testBranch ?? DEFAULT_TEST_BRANCH)
    const [accepted, accept] = useState('')
    const detect = !linkOnly && !!target.writable && !!target.cwd && !saved
    const root = useMachineGitBranch(api, data.machineId, target.cwd ?? null, detect, { refetchInterval: false, staleTime: 0 })
    const repositories = [...(root.isGitRepository ? ['.'] : []), ...root.childRepositories.map(r => r.name)]
    const repo = path ?? (repositories.length === 1 && !root.childRepositoriesTruncated && !root.childRepositoriesError ? repositories[0] : '')
    const child = root.childRepositories.find(r => r.name === repo)
    const sub = useMachineGitBranch(api, data.machineId, child?.cwd ?? null, detect && !!child, { refetchInterval: false, staleTime: 0 })
    const detected = repo === '.' ? root.branch : child ? sub.branch : null
    const dev = branch ?? (detected === 'detached' ? '' : detected ?? '')
    const signature = JSON.stringify([repo, dev, testBranch])
    const first = repo !== saved?.repo || dev !== saved?.branch || testBranch !== (saved?.testBranch ?? DEFAULT_TEST_BRANCH)
    const mode = linkOnly ? 'link' : !target.writable ? 'read' : automatic ? 'auto' : 'confirm'
    const parsed = mode === 'auto' || mode === 'confirm' ? ZenFlowSchema.safeParse({
        mode, repo, branch: dev, model, ...(testBranch !== DEFAULT_TEST_BRANCH && { testBranch })
    }) : null
    const flow = parsed?.success ? parsed.data : undefined
    const canSave = !props.busy && !props.unavailable && name.trim() && (linkOnly || !target.writable || flow && (!first || accepted === signature))
    const replace = routes.rules.findIndex((r, i) => i !== index && r.product === product && r.story === story && r.keyword === keyword.trim())
    const [error, fail] = useState('')
    const submit = () => {
        if (!canSave) return
        const rule: ZenRule = { product, story, keyword, sessionId, flow, auto, skill, name, enabled: index == null || routes.rules[index].enabled !== false }
        if (scope !== 'bug' && replace >= 0 && index != null) return fail(l('已有同范围规则，请编辑原规则。', 'Edit the existing rule instead.'))
        if (scope !== 'bug' && replace >= 0 && !window.confirm(l('替换现有规则：', 'Replace rule: ') + routes.rules[replace].name + '?')) return
        if (auto && mode === 'auto' && !window.confirm(l('后续匹配的 Bug 将自动修复、推送并解决。继续？', 'Automatically fix, push and resolve future matches?'))) return
        const done = (result: ZenResponse) => { if (result.kind === 'ok') close() }
        if (bug) {
            if (scope !== 'bug' || !fixed && target.writable) {
                if (!revision || scope === 'default') return fail(l('请刷新后重试', 'Refresh and retry'))
                send({ op: 'queue', id: bug.id, sessionId, version: bug.version, flow,
                    binding: { revision, scope, name, skill, auto, replace: replace >= 0 } }, done)
            } else send({ op: 'queue', id: bug.id, version: bug.version, sessionId, flow }, done)
        } else {
            const updated = ZenRoutesSchema.safeParse(zenSaveRule(routes, rule, index ?? replace))
            if (!updated.success) return fail(l('检查名称、条件或规则数量。', 'Check name, filters or rule limit.'))
            send({ op: 'routes', routes: updated.data, revision }, done)
        }
    }
    return <>
        {!linkOnly && scope !== 'bug' && <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={auto} onChange={e => props.setAuto(e.target.checked)} />
            {l('后续匹配的 Bug 自动开始处理', 'Start future matches automatically')}
        </label>}
        {!target.linkOnly && <div className="flex rounded-xl bg-[var(--app-secondary-bg)] p-1">
            {([canLink ? 'link' : 'read', 'confirm', 'auto'] as const).map(k => <button key={k} aria-pressed={k === mode}
                disabled={k === 'read' ? !!target.writable : !target.writable || k === 'auto' && fixed && saved?.mode !== 'auto'}
                onClick={() => {
                    setManualLink(k === 'link')
                    if (k === 'link') props.setAuto(false)
                    setAutomatic(k === 'auto')
                }} className={'min-h-10 flex-1 rounded-lg text-sm disabled:opacity-40 ' +
                    (k === mode ? 'bg-[var(--app-bg)] font-medium text-[var(--app-link)] shadow-sm' : '')}>
                {k === 'link' ? l('仅关联', 'Link only') : k === 'read' ? l('只读分析', 'Read only') : k === 'confirm' ? l('半自动', 'Confirm') : l('全自动', 'Auto')}
            </button>)}
        </div>}
        {target.writable && !linkOnly && <>
            {!saved && repositories.length > 1 && <select aria-label={l('仓库', 'Repository')} className={field} value={repo}
                onChange={e => { setPath(e.target.value); setBranch(undefined) }}>
                <option value="">{l('选择仓库', 'Select repository')}</option>
                {repositories.map(r => <option key={r}>{r}</option>)}
            </select>}
            {flow && <label className="flex min-h-10 items-center gap-2 text-sm">
                {first && <input type="checkbox" checked={accepted === signature} onChange={e => accept(e.target.checked ? signature : '')} />}
                <GitBranch size={16} />{first && l('确认仓库和分支：', 'Confirm repository and branch: ')}{repo} / {dev} → {testBranch}
            </label>}
            {!flow && <p className={muted}>{root.fetching || sub.fetching ? l('识别仓库中…', 'Detecting repository…')
                : l('请在高级设置填写仓库及两个不同的分支，开发分支不能用 main、master、test。', 'Choose a repository and distinct development and test branches in Advanced.')}</p>}
            <p className={muted}>{automatic ? l('自动修复、测试、审查，推送并解决。', 'Auto fix, test, review, push and resolve.')
                : l('修复、推送前分别确认，核验后解决。', 'Confirm before fixing and pushing.')}</p>
        </>}
        {!fixed && (!bug || target.writable || scope !== 'bug') && <details className="space-y-2 text-sm">
            <summary className="cursor-pointer py-2 text-[var(--app-link)]">{l('高级设置', 'Advanced')}</summary>
            {!bug && <>
                <input className={field} placeholder={l('规则名称', 'Rule name')} maxLength={100} value={name} onChange={e => props.setName(e.target.value)} />
                <input className={field} placeholder={l('标题包含', 'Title contains')} maxLength={100} value={keyword} onChange={e => props.setKeyword(e.target.value)} />
            </>}
            {target.writable && !linkOnly && <>
                <label>{l('相对仓库目录', 'Repository folder')}<input className={field} value={repo} onChange={e => { setPath(e.target.value); setBranch('') }} /></label>
                <label>{l('开发分支', 'Development branch')}<input className={field} value={dev} onChange={e => setBranch(e.target.value)} /></label>
                <label>{l('测试分支', 'Test branch')}<input className={field} value={testBranch} onChange={e => setTestBranch(e.target.value)} /></label>
                <label>{l('审查模型', 'Review model')}<input className={field} value={model} onChange={e => setModel(e.target.value)} /></label>
            </>}
            {!linkOnly && <select className={field} aria-label="Skill" value={skill}
                onChange={e => setSkill(e.target.value === 'bc-analysis' ? 'bc-analysis' : 'analysis')}>
                <option value="bc-analysis">bc-handle-zendao-bugs</option><option value="analysis">{l('通用规范', 'General')}</option>
            </select>}
        </details>}
        {(error || props.notice) && <p role="alert" className="text-sm text-red-500">{error || props.notice}</p>}
        <button className={primary} disabled={!canSave} onClick={submit}>{!bug ? l('保存', 'Save')
            : automatic ? l('确认自动修复、推送并解决', 'Auto fix, push & resolve')
                : scope === 'bug' ? l('加入处理队列', 'Add to queue') : l('保存规则并入队', 'Save rule & queue')}</button>
    </>
}
