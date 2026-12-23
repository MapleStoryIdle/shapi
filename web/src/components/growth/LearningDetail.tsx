import { Link, useNavigate } from '@tanstack/react-router'
import type { LearningBoard } from '@hapi/protocol/schemas'
import AutomationCenter from '@/components/AutomationCenter'
import { PredictionSettingsRows } from '@/components/settings/PredictionSettingsRows'
import { SectionPanel, panelClass, panelLinkClass } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'
import { CapabilityObservations } from './CapabilityObservations'
import { ScenarioMemoryPanel } from './ScenarioMemoryPanel'
import { GrowthCenter } from './GrowthCenter'
import { GrowthUsage } from './LearningTools'
import { amount, type Card, type Label } from './learningCards'

export default function LearningDetail({ card, board, l }: { card: Card; board: LearningBoard; l: Label }) {
    const navigate = useNavigate()
    const { t } = useTranslation()
    const { id, rows } = card
    const job = id === 'prompts' || id === 'growth'
    const draft = id === 'draft' || id === 'prefetch' || id === 'habit'
    const owner = job ? board.workspace : board.personal
    return <>
        {rows && owner && <SectionPanel title={l('近七天调用', 'Last seven days')} action={
            <Link className={panelLinkClass + ' text-sm'} to="/growth/settings">{l('模型与预算', 'Model & budget')} ›</Link>}>
            <div className="divide-y divide-[var(--app-divider)] px-4 text-sm tabular-nums">
                {!rows.length && <p className="py-4 text-[var(--app-hint)]">{l('暂无调用记录', 'No calls yet')}</p>}
                {rows.slice().reverse().map((row, i) => <div className="flex flex-wrap items-center justify-between gap-2 py-3" key={i}>
                    <div className="min-w-0 break-all">{row.start} · {row.model ?? '—'} · {row.effort}</div>
                    <div>{row.calls} {l('次', 'calls')} · {row.reported ? row.tokens : '—'} tokens{row.priced > 0 && ' · ' + amount([row])}</div>
                </div>)}
            </div>
        </SectionPanel>}
        {job ? <SectionPanel title={t('growth.scheduled')}>
            <AutomationCenter growthOnly learningKind={id} back={() => void navigate({ to: '/automations' })}
                openTask={task => void navigate({ to: '/tasks', search: { task } })} />
        </SectionPanel> : id === 'scene' ? <ScenarioMemoryPanel expanded />
            : id === 'toolStats' ? <CapabilityObservations expanded />
            : draft || id === 'optimize' ? <>
                <div className={panelClass + ' text-sm'}>
                    <PredictionSettingsRows visible={{ prediction: draft, optimize: !draft, library: !draft }} />
                </div>
                {draft && <GrowthUsage />}
            </> : <>
                <Link className={panelLinkClass + ' text-sm'} to="/growth/settings">{t('growth.settings')} ›</Link>
                <GrowthCenter key={id} embedded initialPage={id === 'learning' ? 'overview' : id === 'memory' ? 'memories' : 'report'}
                    initialTab={id === 'memory' ? 'pending' : 'active'} />
            </>}
    </>
}
