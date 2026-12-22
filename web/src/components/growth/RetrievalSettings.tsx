import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { MemoryBackendSchema, MemoryThresholdsSchema, memoryThresholdBounds, memoryThresholdPresets,
    type GrowthAction, type GrowthProject, type GrowthView, type MemoryThresholds } from '@hapi/protocol/schemas'
import { Button } from '@/components/ui/button'
import { fieldClass, hintClass, panelClass, panelLinkClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import { MemoryThresholdTest } from './MemoryThresholdTest'

type Props = {
    settings: NonNullable<GrowthView['retrieval']>
    searchable: boolean
    busy: boolean
    save: (action: GrowthAction) => void
    project?: GrowthProject
}
type Field = keyof MemoryThresholds
const strategies = ['precise', 'balanced', 'recall', 'custom'] as const
type Strategy = typeof strategies[number]
const fields = Object.keys(memoryThresholdBounds) as Field[]
const equal = (a: MemoryThresholds, b: MemoryThresholds) => fields.every(key => a[key] === b[key])
const format = (values: MemoryThresholds) => Object.fromEntries(fields.map(key => [key, values[key].toFixed(2)]))

export function RetrievalSettings(props: Props) {
    const { settings } = props
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const version = JSON.stringify([settings.backend, settings.settings?.thresholds])
    return <section className={panelClass + ' px-4 text-sm'}>
        <button type="button" className="flex min-h-12 w-full items-center justify-between gap-2 text-left font-medium"
            aria-expanded={open} onClick={() => setOpen(!open)}>
            {t('growth.retrieval')} · {t('growth.backend.' + settings.backend)}
            {settings.backend !== 'local' && ' · ' + t('growth.index.' + settings.status)}
            <ChevronDown size={16} aria-hidden className={open ? 'rotate-180' : ''} />
        </button>
        {open && <Editor key={version} {...props} />}
    </section>
}

function Editor({ settings, searchable, project, busy, save }: Props) {
    const { t } = useTranslation()
    const [backend, setBackend] = useState(settings.backend)
    const saved = settings.settings?.thresholds ?? memoryThresholdPresets.balanced
    const [values, edit] = useState(() => format(saved))
    const [selected, select] = useState<Strategy>(() => !settings.settings?.thresholds ? 'balanced'
        : equal(saved, memoryThresholdPresets.precise) ? 'precise'
        : equal(saved, memoryThresholdPresets.recall) ? 'recall' : 'custom')
    const choose = (strategy: Strategy) => {
        select(strategy)
        if (strategy !== 'custom') edit(format(memoryThresholdPresets[strategy]))
    }
    const [testing, test] = useState(false)
    const parsed = MemoryThresholdsSchema.safeParse(Object.fromEntries(fields.map(key => [key, Number(values[key])])))
    const draft = parsed.success && selected !== 'balanced' ? parsed.data : null
    const thresholdChanged = parsed.success && (!equal(saved, parsed.data) || !!draft !== !!settings.settings?.thresholds)
    const backendChanged = backend !== settings.backend
    const changed = backendChanged || thresholdChanged
    const local = backend === 'local'
    const label = (key: string) => t('growth.threshold.' + key)
    const control = (key: Field, name: string, group?: string) => {
        const [min, max] = memoryThresholdBounds[key]
        const field = { min, max, step: 0.01, title: min.toFixed(2) + ' – ' + max.toFixed(2) }
        const accessibleName = group ? group + ' · ' + name : name
        const invalid = !parsed.success && parsed.error.issues.some(issue => issue.path[0] === key)
        const change = (value: string) => {
            select('custom')
            edit(previous => ({ ...previous, [key]: value }))
        }
        return <div key={key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_5.25rem] items-center gap-x-3 gap-y-1">
            <span className="min-w-0 text-sm">{name}</span>
            <input type="number" inputMode="decimal" {...field} value={values[key]} aria-label={accessibleName} aria-invalid={invalid}
                className={fieldClass + ' row-span-2 px-2 text-right tabular-nums aria-invalid:border-red-500'}
                onChange={event => change(event.currentTarget.value)} />
            <input type="range" {...field} aria-label={accessibleName + ' ' + label('slider')} value={invalid ? saved[key] : values[key]}
                className="h-6 w-full min-w-0 cursor-pointer accent-[var(--app-link)] disabled:cursor-default"
                onChange={event => change(event.currentTarget.valueAsNumber.toFixed(2))} />
        </div>
    }
    return <div className="grid min-w-0 gap-3 pb-4">
        <select className={fieldClass} aria-label={t('growth.retrieval')} value={backend} disabled={busy}
            onChange={event => setBackend(MemoryBackendSchema.parse(event.currentTarget.value))}>
            {MemoryBackendSchema.options.map(key => <option key={key} value={key} disabled={key === 'qdrant' && !settings.qdrant}>
                {t('growth.backend.' + key)}
            </option>)}
        </select>
        {!local && <p className={hintClass}>{t(backend === 'adaptive' ? 'growth.adaptivePrivacy' : 'growth.semanticPrivacy')}</p>}
        <fieldset disabled={busy} className="grid min-w-0 gap-3 border-t border-[var(--app-divider)] pt-3">
            <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{label('strategy')}</h3>
                <button type="button" className={panelLinkClass + ' min-h-9'} onClick={() => choose('balanced')}>
                    {label('reset')}
                </button>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--app-secondary-bg)] p-1 sm:grid-cols-4" role="group" aria-label={label('strategy')}>
                {strategies.map(key => <Button type="button" key={key} variant={selected === key ? 'default' : 'outline'}
                    className="min-w-0 px-1 text-[13px]" aria-pressed={selected === key}
                    onClick={() => choose(key)}>{label(key)}</Button>)}
            </div>
            {control('minimum', label('minimum'))}
            {control('ambiguous', label('ambiguous'))}
            {!parsed.success && <p role="alert" className="text-sm text-red-500">{label('invalid')}</p>}
            {local && <p className={hintClass}>{label('local')}</p>}
            {(['mcp', 'auto'] as const).map(key => <fieldset key={key} disabled={local}
                className="grid min-w-0 gap-3 border-t border-[var(--app-divider)] pt-2 disabled:opacity-50">
                <legend className="pr-2 font-medium">{label(key)}</legend>
                {control(key === 'auto' ? 'autoScore' : 'searchScore', label('score'), label(key))}
                {control(key === 'auto' ? 'autoMargin' : 'searchMargin', label('margin'), label(key))}
            </fieldset>)}
        </fieldset>
        <div className="flex flex-wrap justify-end gap-2">
            {searchable && <Button type="button" variant="outline" disabled={busy || backendChanged}
                aria-expanded={testing && !backendChanged} onClick={() => test(!testing)}>
                {label(testing && !backendChanged ? 'cancel' : 'compare')}
            </Button>}
            <Button type="button" disabled={busy || !changed || !parsed.success || (backend === 'qdrant' && !settings.qdrant)}
                onClick={() => save({ action: 'retrieval', backend, budget: settings.budget,
                    ...(thresholdChanged ? { settings: { thresholds: draft } } : {}) })}>{t('button.save')}</Button>
        </div>
        {backendChanged && <p className={hintClass}>{label('saveBackend')}</p>}
        {searchable && testing && !backendChanged && <MemoryThresholdTest project={project} semantic={!local}
            thresholds={draft} disabled={busy || !parsed.success} />}
    </div>
}
