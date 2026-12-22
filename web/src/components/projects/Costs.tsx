import { formatNanoUsd } from '@/lib/format-cost'
import { formatCompactTokenCount as count } from '@/lib/format-token-count'
import { Distribution } from '@/components/ui/MetricCharts'
import { useState } from 'react'
import { ChevronDown, Coins } from 'lucide-react'
import type { ProjectBoard, ProjectCost } from '@hapi/protocol/schemas'
import { useCopy } from './copy'

function money(nano: number, priced: number) {
    return priced ? formatNanoUsd(nano) : '—'
}

export function Costs({ data, expanded = false }: { data: ProjectBoard; expanded?: boolean }) {
    const { cn, label } = useCopy()
    const [itemOnly, setItemOnly] = useState(false)
    const [open, setOpen] = useState(expanded)
    const rows = (itemOnly ? data.costs?.ticket : data.costs?.project) ?? []
    const sum = (key: Exclude<keyof ProjectCost, 'role'>) => rows.reduce((s, row) => s + row[key], 0)
    const total = sum('input') + sum('output')
    const missing = sum('turns') - sum('reported')
    const unpriced = total - sum('pricedTokens')
    return <section className="pm-card pm-cost">
        <button type="button" className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 py-3 text-left"
            onClick={() => setOpen(!open)} aria-expanded={open}>
            <span className="inline-flex items-center gap-2 font-semibold">
                <Coins size={18} className="pm-blue" aria-hidden />
                {itemOnly ? cn ? '事项成本' : 'Item cost' : cn ? '项目成本' : 'Project cost'}
            </span>
            <span className="flex flex-1 flex-wrap gap-x-5 gap-y-1 text-sm tabular-nums">
                <span><b>{sum('reported') ? count(total) : '—'}</b> Tokens</span>
                <span className="pm-muted">{cn ? '已计价部分估算' : 'Estimated subtotal'} <b className="pm-blue">{money(sum('nanoUsd'), sum('pricedTokens'))}</b></span>
            </span>
            <ChevronDown size={17} aria-hidden className={open ? 'rotate-180' : ''} />
        </button>
        {open && <div className="pm-record grid gap-3 pb-4">
            <div className="pm-filters" role="group" aria-label={cn ? '统计范围' : 'Cost scope'}>
                <button aria-pressed={!itemOnly} onClick={() => setItemOnly(false)}>{cn ? '全项目' : 'Project'}</button>
                <button disabled={!data.selected} aria-pressed={itemOnly} onClick={() => setItemOnly(true)}>{cn ? '当前事项' : 'Selected'}</button>
            </div>
            {rows.length ? <>
                {sum('reported') > 0 && <Distribution label={cn ? 'Token 构成' : 'Token breakdown'} format={count} rows={[
                    [cn ? '输入' : 'Input', sum('input'), 'bg-sky-500'],
                    [cn ? '输出' : 'Output', sum('output'), 'bg-teal-500']
                ]} />}
                <div className="pm-muted flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
                    {sum('reported') > 0 && <span>{cn ? '输入中已知缓存' : 'Reported cached input'} · {count(sum('cached'))}</span>}
                    <span>{cn ? '有用量回执' : 'Reported turns'} · {sum('reported')} / {sum('turns')}</span>
                </div>
                <ul>
                    {rows.map(row => <li className="pm-charge" key={row.role}>
                        <strong>{label(row.role)}</strong>
                        <span className="pm-muted text-[13px]">{cn ? '输入 / 输出' : 'In / out'} · {row.reported ? count(row.input) + ' / ' + count(row.output) : '—'}</span>
                        <span>{row.reported ? count(row.input + row.output) : '—'} Tokens</span>
                        <b>{money(row.nanoUsd, row.pricedTokens)}</b>
                        <span aria-hidden className="pm-share"><span style={{ width: ((row.input + row.output) / Math.max(total, 1) * 100) + '%' }} /></span>
                    </li>)}
                </ul>
                {(missing > 0 || unpriced > 0) && <p className="pm-muted text-[13px]">
                    {cn ? missing + ' 轮缺少用量回执，' + count(unpriced) + ' Tokens 未计价。' :
                        missing + ' unreported turns, ' + count(unpriced) + ' unpriced tokens.'}
                </p>}
            </> : <p className="pm-muted text-sm">{cn ? '暂无项目调度用量' : 'No recorded project turns yet'}</p>}
            <p className="pm-muted text-[13px]">{cn ? '统计已结束的项目 Agent 回合，按模型和缓存价格估算美元费用，非实际账单。' :
                'Finished project agent turns only. USD estimates use model and cache rates, not invoiced charges.'}</p>
        </div>}
    </section>
}
