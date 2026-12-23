import { useEffect, useRef, useState } from 'react'
import { MemoryThresholdTestSchema, type GrowthProject, type MemoryThresholdComparison,
    type MemoryThresholdRun, type MemoryThresholdTest as TestInput } from '@hapi/protocol/schemas'
import { RunnerSelect } from '@/components/RunnerSelect'
import { Button } from '@/components/ui/button'
import { fieldClass, hintClass } from '@/components/ui/SectionPanel'
import { useMachines } from '@/hooks/queries/useMachines'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { memoryReasons } from './memoryReasons'

function Result({ run, label, channel }: { run: MemoryThresholdRun; label: string; channel: TestInput['channel'] }) {
    const { t, locale } = useTranslation()
    const gate = run.thresholds
    const auto = channel === 'auto'
    const semantic = run.method === 'semantic' || run.method === 'mixed'
    return <section className="min-w-0 rounded-xl border border-[var(--app-divider)] p-3">
        <h4 className="font-medium">{label}</h4>
        <p className={hintClass + ' mt-1 tabular-nums'}>
            {t('growth.threshold.minimum')} {gate.minimum.toFixed(2)} · {t('growth.threshold.ambiguous')} {gate.ambiguous.toFixed(2)}
        </p>
        {semantic && <p className={hintClass + ' tabular-nums'}>
            {t('growth.threshold.score')} ≥ {(auto ? gate.autoScore : gate.searchScore).toFixed(2)}
            {' · '}{t('growth.threshold.margin')} ≥ {(auto ? gate.autoMargin : gate.searchMargin).toFixed(2)}
            {run.margin !== undefined && <> · {t('growth.threshold.lead')} {run.margin.toFixed(3)}</>}
            {run.single && <> ({t('growth.threshold.single')})</>}
        </p>}
        {run.method === 'fallback' && <p className={hintClass}>{t('growth.threshold.fallback')}</p>}
        {run.method === 'local' && <p className={hintClass}>{t('growth.threshold.unused')}</p>}
        {run.reason && <p className="mt-2 font-medium">{memoryReasons(locale)[run.reason]}</p>}
        <ol className="mt-1 divide-y divide-[var(--app-divider)]">
            {run.candidates.map((item, index) => <li key={index} className="grid gap-1 py-2 last:pb-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
                    <strong className={item.decision === 'returned' ? 'text-[var(--app-link)]' : 'text-[var(--app-hint)]'}>
                        {t('growth.threshold.decision.' + item.decision)}
                    </strong>
                    {item.via && item.decision === 'returned' && <span>{t('growth.threshold.via.' + item.via)}</span>}
                    {item.similarity !== undefined && <span>{t('growth.threshold.score')} {item.similarity.toFixed(3)}</span>}
                    {item.confidence !== undefined && <span>{t('growth.threshold.confidence')} {item.confidence.toFixed(3)}
                        {item.threshold !== undefined && ' / ' + item.threshold.toFixed(2)}</span>}
                </div>
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
            </li>)}
        </ol>
    </section>
}

export function MemoryThresholdTest({ project, thresholds, semantic, disabled }: {
    project?: GrowthProject; thresholds: TestInput['thresholds']; semantic: boolean; disabled: boolean
}) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const { machines, isLoading } = useMachines(api, true)
    const [chosen, choose] = useState(project?.machineId ?? '')
    const [path, setPath] = useState(project?.path ?? '')
    const [text, setText] = useState('')
    const [channel, select] = useState<TestInput['channel']>('mcp')
    const [result, show] = useState<MemoryThresholdComparison>()
    const [error, fail] = useState(false)
    const [running, setRunning] = useState(false)
    const request = useRef<AbortController | null>(null)
    const online = machines.filter(machine => machine.active)
    const machineId = chosen || (online.length === 1 ? online[0].id : '')
    const available = online.some(machine => machine.id === machineId)
    const input = MemoryThresholdTestSchema.safeParse({ project: { machineId, path }, text, channel, thresholds })
    const draft = JSON.stringify(thresholds)
    // No query key, background refresh or automatic retry can replay a question.
    useEffect(() => {
        show(undefined)
        fail(false)
        setRunning(false)
        return () => {
            request.current?.abort()
            request.current = null
        }
    }, [api, machineId, available, path, text, channel, draft, disabled])
    async function compare() {
        if (!input.success || !available || disabled || request.current) return
        const controller = new AbortController()
        request.current = controller
        setRunning(true)
        fail(false)
        show(undefined)
        try {
            const value = await api.testMemoryThresholds(input.data, controller.signal)
            if (!controller.signal.aborted) show(value)
        } catch {
            if (!controller.signal.aborted) fail(true)
        } finally {
            if (request.current === controller) {
                request.current = null
                setRunning(false)
            }
        }
    }
    return <form className="grid min-w-0 gap-3 border-t border-[var(--app-divider)] pt-3" onSubmit={event => {
        event.preventDefault()
        void compare()
    }}>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <RunnerSelect machines={online} value={machineId} label={t('openViking.machine')} loading={isLoading}
                empty={t(online.length ? 'openViking.machine' : 'skills.noOnlineRunners')}
                onChange={id => { choose(id); setPath('') }} />
            <input className={fieldClass} aria-label={t('growth.path')} placeholder={t('growth.path')} maxLength={512}
                value={path} onChange={event => setPath(event.currentTarget.value)} />
        </div>
        <div className="flex gap-2">
            {(['mcp', 'auto'] as const).map(key => <Button type="button" key={key} className="min-w-0 flex-1"
                variant={key === channel ? 'default' : 'outline'} aria-pressed={key === channel} onClick={() => select(key)}>
                {t('growth.threshold.' + key)}
            </Button>)}
        </div>
        <input className={fieldClass} autoComplete="off" aria-label={t('growth.threshold.question')}
            placeholder={t('growth.threshold.question')} value={text} maxLength={200} onChange={event => setText(event.currentTarget.value)} />
        {text && path && machineId && !input.success && <p className={hintClass}>{t('growth.invalid')}</p>}
        <p className={hintClass}>{t('growth.threshold.readOnly')}{semantic && ' ' + t('growth.threshold.model')}</p>
        <Button type="submit" disabled={disabled || running || !available || !input.success}>
            {running ? t('growth.loading') : t('growth.threshold.run')}
        </Button>
        {error && <p role="alert" className={hintClass}>{t('growth.threshold.failed')}</p>}
        {result && <div role="status" className="grid min-w-0 gap-2">
            {result.localSnapshot && <p className={hintClass}>{t('growth.threshold.localSnapshot')}</p>}
            {result.partial && <p className={hintClass}>{t('growth.threshold.partial')}</p>}
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                <Result run={result.current} channel={channel} label={t('growth.threshold.current')} />
                <Result run={result.draft} channel={channel} label={t('growth.threshold.draft')} />
            </div>
        </div>}
    </form>
}
