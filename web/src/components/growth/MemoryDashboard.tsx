import { useState } from 'react'
import { ChevronDown, Layers3, Workflow } from 'lucide-react'
import { memoryRules, type MemoryRuntime } from '@hapi/protocol/schemas'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { hintClass, panelClass, SectionPanel } from '@/components/ui/SectionPanel'
import { useTranslation } from '@/lib/use-translation'

type Channel = keyof MemoryRuntime['metrics']
type Step = MemoryRuntime['rules']['steps'][number]
type Row = [string, string | number]
const percent = (n: number, total: number) => total ? (n * 100 / total).toFixed(1) + '%' : '—'
const mean = (ms: number, total: number) => total ? (ms / total).toFixed(1) + ' ms' : '—'

function Figures({ rows }: { rows: Row[] }) {
    return <dl className="divide-y divide-[var(--app-divider)] px-4 text-sm">
        {rows.map(([label, value]) => <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-3">
            <dt className="text-[var(--app-hint)]">{label}</dt>
            <dd className="ml-auto text-right font-medium tabular-nums">{value}</dd>
        </div>)}
    </dl>
}

export function MemoryDashboard({ data }: { data: MemoryRuntime }) {
    const { t, locale } = useTranslation()
    const l = (zh: string, en: string) => locale === 'zh-CN' ? zh : en
    const [channel, change] = useState<Channel>('mcp')
    const { rules, retrieval: current, activity, delivery, night } = data
    const m = data.metrics[channel]
    const auto = channel === 'auto'
    const gate = auto ? rules.auto : rules.search
    const customSearch = rules.search.score !== memoryRules.search.score || rules.search.margin !== memoryRules.search.margin
    const budget = rules.budgets[current?.budget ?? rules.defaultBudget]
    const mode = current ? t('growth.backend.' + current.backend) : l('搜索关闭', 'Search off')
    const steps: Record<Step, { title: string; count: number; detail: string; rule: string }> = {
        request: {
            title: l('进入检索', 'Fresh lookups'), count: m.lookups,
            detail: l(`缓存复用 ${m.cached} · 未发起 ${m.requests - m.cached - m.lookups}`, `${m.cached} cached · ${m.requests - m.cached - m.lookups} bypassed`),
            rule: l('仅统计获准请求，跳过实时数据问题。只读当前身份、作用域内有效且未被覆盖的记忆。', 'Authorized requests only. Skip live data. Read only active, unexpired, non-overridden notes in scope.')
                + (auto ? l('自动引用还会跳过确认语。', ' Automatic lookup skips acknowledgements.')
                    : l(`会话内缓存 ${rules.cacheMs / 1000} 秒，复用前复查权限。`, ` Recheck scope on use of the ${rules.cacheMs / 1000}s session cache.`))
        },
        scene: {
            title: t('growth.sceneFence'), count: m.sceneFenced,
            detail: l('启用手工场景时的检索次数，不代表规则命中。', 'Lookups with manual scenarios enabled, not rule matches.'),
            rule: l('同主题先选更具体的范围；同级矛盾时不用。上限 ', 'Prefer narrower scopes. Abstain on ties. Limit: ')
                + rules.scenarios.candidates
        },
        recall: {
            title: l('找到候选', 'Candidates found'), count: m.retrieved,
            detail: l(`BM25 检索 ${m.bm25} · 本地命中 ${m.local} · 语义命中 ${m.semantic} · 融合 ${m.fusion}`,
                `${m.bm25} BM25 lookups · ${m.local} local · ${m.semantic} semantic · ${m.fusion} fused`),
            rule: l(`本地最多 ${rules.localDepth} 条；自适应优先查本地。混合检索每路取前 ${rules.depth} 条，按名次融合（RRF k=${rules.fusionK}）。精确标识符不走语义扩展。`,
                `Local cap ${rules.localDepth}. Adaptive tries local first. Hybrid fuses up to ${rules.depth} per path by position (RRF k=${rules.fusionK}). Exact identifiers bypass semantic expansion.`)
        },
        rank: {
            title: l('有可评估结果', 'Ranked matches'), count: m.ranked,
            detail: l(`语义降级 ${m.fallback} · 重排尝试 ${m.reranks} · 顺序改变 ${m.reordered}`,
                `${m.fallback} fallbacks · ${m.reranks} rerank attempts · ${m.reordered} reordered`)
                + (m.manualThresholds ? ' · ' + t('growth.threshold.manual', { n: m.manualThresholds }) : ''),
            rule: current?.backend === 'local' ? t('growth.threshold.local')
                : l(`语义首选需得分 ≥ ${gate.score}、领先 ≥ ${gate.margin}。`, `Semantic winner: score ≥ ${gate.score}, lead ≥ ${gate.margin}.`)
                + (auto ? l('不使用重排，也不降低语义门槛。', ' No reranking or relaxed semantic threshold.')
                    : (customSearch ? l('补充检索遵循手动语义门槛。原文独立命中不受此限。',
                        ' Supplementary semantic matches use these thresholds. Independent lexical matches remain eligible.')
                    : l(`有独立原文佐证时可用 ${rules.corroborated.score} / ${rules.corroborated.margin}。记忆系统问题先在记忆域候选中竞争，复核补救最低 0.50；普通事实查询不走该路径。混合复核先核验原文，再按融合顺序取 2 至 ${rules.rerankDepth} 条重排；超时 ${rules.rerankTimeoutMs} ms 回退。`,
                        ` With independent evidence: ${rules.corroborated.score} / ${rules.corroborated.margin}. Memory-system queries route through domain candidates first, with a 0.50 rescue floor; ordinary fact lookups bypass it. Hybrid review checks evidence first, then reranks 2 to ${rules.rerankDepth} supported notes in fusion order. Fallback after ${rules.rerankTimeoutMs} ms.`))
                        + (m.reviewExperiment ? l(` 复核实验 ${m.reviewExperiment} 次：保留全文原排名 ${m.reviewShortlist} 次，原文 BM25 比较同分候选 ${m.reviewContrast} 次，按来源和内容减少重复线索 ${m.reviewDiversity} 次，池内统计佐证 ${m.reviewConsensus} 次。线索不算核验通过。`,
                            ` Review experiment: ${m.reviewContrast} of ${m.reviewExperiment} requests compared tied candidates using original-text BM25. Original full-text order retained: ${m.reviewShortlist}. Diversified by source and content: ${m.reviewDiversity}. Corroborated within scope: ${m.reviewConsensus}. References are not verified answers.`) : ''))
        },
        judge: {
            title: l('通过原文核验', 'Passed evidence checks'), count: m.passed,
            detail: l(`进入核验 ${m.judged} · 证据不足或冲突 ${m.unsupported} · 高风险拦截 ${m.riskBlocked}`,
                `${m.judged} checked · ${m.unsupported} insufficient or conflicting · ${m.riskBlocked} high-risk blocked`),
            rule: l(`动作、属性和限定条件要与原文相符。同义措辞和问法不同也要有原文证据，不能用重排分代替。普通直接匹配的默认覆盖门槛 ${gate.coverage}，基础置信度 ${rules.confidence.minimum}，难区分时提高到 ${rules.confidence.ambiguous}；弱匹配需两处原文佐证，置信度 ≥ ${gate.pairScore}、覆盖 ≥ ${gate.pairCoverage}、领先倍数 ≥ ${gate.pairRatio}。`,
                `Check action, property and qualifiers against the original. Alternate wording still needs original evidence, not a rerank score. Default direct coverage ${gate.coverage}, confidence ${rules.confidence.minimum} (${rules.confidence.ambiguous} for ambiguous matches); weak matches require two spans, confidence ≥ ${gate.pairScore}, coverage ≥ ${gate.pairCoverage} and lead ratio ≥ ${gate.pairRatio}.`)
        },
        return: {
            title: auto ? l('交给注入检查', 'Sent to delivery checks') : l('返回通过规则检查的候选', 'Candidates passing rule checks'),
            count: m.returned,
            detail: auto ? l('投递前还要去重、检查预算', 'Deduplication and budget checks follow')
                : l(`另有 ${m.leads} 次仅返回线索，由 Agent 核对原文`, `Review-only responses excluded: ${m.leads}. The Agent checks the source.`)
                    + (m.reviewBackfill ? l(`，其中 ${m.reviewBackfill} 次在预算内补位`, ` Filled within budget: ${m.reviewBackfill}.`) : ''),
            rule: auto ? l(`最多 ${rules.autoLimit} 条、${rules.autoChars} 字符。近 ${budget.repeat} 轮去重，单次 / 滚动上限 ${budget.single} / ${budget.rolling} tokens。`,
                `At most ${rules.autoLimit} note(s), ${rules.autoChars} characters. Deduplicate over ${budget.repeat} turns. Single / rolling budgets: ${budget.single} / ${budget.rolling} tokens.`)
                : l(`按主题或正文去重，最多 ${rules.searchLimit} 条，混合复核最多 ${rules.reviewLimit} 条；上限 ${rules.searchChars} 字符、估算 ${rules.maxTokens} tokens。`,
                    `Deduplicate by topic or text. Up to ${rules.searchLimit} notes, ${rules.reviewLimit} for hybrid review. Cap: ${rules.searchChars} characters and ~${rules.maxTokens} tokens.`)
        }
    }
    const pending = rules.pendingReasons.reduce((total, key) => total + (activity.writes?.[key] ?? 0), 0)
    const limits = rules.night
    const feedback = activity.feedback
    const resolved = feedback?.resolved ?? 0
    const partial = feedback?.partial ?? 0
    const failed = feedback?.unresolved ?? 0
    const answers = resolved + partial + failed
    const on = l('已配置', 'Configured')
    const off = l('未配置', 'Not configured')
    const state = { off, configured: on, ready: l('已加载', 'Loaded'), fallback: l('降级中', 'Fallback') }
    const pipeline = l('检索路径', 'Retrieval path')
    const providerCount = data.fabric?.providers.filter(provider => provider.enabled).length ?? 0
    const providerNames = data.fabric?.providers.filter(provider => provider.enabled).map(provider => provider.id).join(' · ') || '—'
    const rejectionRate = percent(Math.max(0, m.judged - m.passed), m.judged)
    return <>
        <section className="grid grid-cols-2 gap-2 md:grid-cols-4" aria-label={l('记忆检索核心指标', 'Memory retrieval KPIs')}>
            {[
                [l('通过核验', 'Evidence pass'), percent(m.passed, m.judged)],
                [l('候选命中', 'Candidates'), m.lookups ? `${m.retrieved} / ${m.lookups}` : '—'],
                [l('证据拒绝', 'Evidence rejected'), rejectionRate],
                [l('平均耗时', 'Mean latency'), mean(m.elapsedMs, m.requests)]
            ].map(([label, value]) => <div key={label} className={panelClass + ' min-w-0 p-3'}>
                <div className="truncate text-xs text-[var(--app-hint)]">{label}</div>
                <div className="mt-1 text-lg font-semibold tabular-nums sm:text-2xl">{value}</div>
            </div>)}
        </section>
        <section className={panelClass + ' p-4'}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-semibold"><Workflow size={17} aria-hidden className="text-[var(--app-link)]" />{mode}</h2>
                <code className="text-xs text-[var(--app-hint)]">{l('规则', 'Rules')} v{rules.version} · {data.revision}</code>
            </div>
            <ChatDetailTabs<Channel> idPrefix="runtime" label={pipeline} value={channel} onChange={change}
                tabs={[{ value: 'mcp', label: l('主动搜索', 'Agent search') }, { value: 'auto', label: l('自动注入', 'Auto-injection') }]} />
            <div role="tabpanel" id={'runtime-panel-' + channel} aria-labelledby={'runtime-tab-' + channel}>
                <dl className="my-4 grid grid-cols-3 gap-2">
                    {([[l('请求数', 'Requests'), m.requests], [l('引擎平均耗时', 'Mean engine time'), mean(m.elapsedMs, m.requests)],
                        [l('找到候选占比', 'With candidates'), percent(m.retrieved, m.lookups)]] as Row[]).map(([label, value]) =>
                        <div key={label}><dt className="text-xs text-[var(--app-hint)]">{label}</dt>
                            <dd className="mt-1 text-lg font-semibold tabular-nums sm:text-2xl">{value}</dd></div>)}
                </dl>
                {auto && !current?.auto && <p className={hintClass}>{l('当前自动注入已关闭。', 'Auto-injection is off.')}</p>}
                {!auto && !data.searchEnabled && <p className={hintClass}>{l('当前主动搜索已关闭。', 'Agent search is off.')}</p>}
                {!m.requests && <p className={hintClass}>{l('本版暂无请求，展开节点可查看规则。', 'No requests on this revision. Expand a step for its rules.')}</p>}
                <ol className="divide-y divide-[var(--app-divider)]">
                    {rules.steps.map((key, i) => {
                        const { title, count, detail, rule } = steps[key]
                        return <li key={key}><details className="group">
                            <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto_auto] items-center gap-x-2 py-3 text-sm [&::-webkit-details-marker]:hidden">
                                <span aria-hidden className="text-xs tabular-nums text-[var(--app-hint)]">0{i + 1}</span>
                                <span className="font-medium">{title}</span>
                                <span className="tabular-nums"><b>{count}</b> · {percent(count, m.lookups)}</span>
                                <ChevronDown size={15} aria-hidden className="group-open:rotate-180" />
                                <span aria-hidden className="col-span-3 col-start-2 my-2 h-1.5 rounded-full bg-[var(--app-subtle-bg)]">
                                    <span className="block h-full rounded-full bg-[var(--app-link)]" style={{ width: m.lookups ? percent(count, m.lookups) : 0 }} />
                                </span>
                                <span className="col-span-3 col-start-2 text-xs text-[var(--app-hint)]">{detail}</span>
                            </summary>
                            <p className="mb-3 rounded-xl bg-[var(--app-subtle-bg)] p-3 text-sm leading-6">{rule}</p>
                        </details></li>
                    })}
                </ol>
                <p className="mt-1 text-xs text-[var(--app-hint)]">{l('比例按本版实际检索请求计算，不含缓存和跳过项。通过规则核验不代表答对。', 'Percentages use fresh lookups on this revision, excluding cache hits and skips. Not recall.')}</p>
            </div>
        </section>
        <SectionPanel title={l('实际反馈与投递', 'Feedback and delivery')} action={<span className={hintClass}>{l('近 7 天 · 所有版本', '7 days · All revisions')}</span>}>
            <Figures rows={auto ? [
                [l('确认投递 · 自动 / 手动', 'Delivered · auto / manual'), delivery.automatic + ' / ' + delivery.quoted],
                [l('旧数据未分渠道', 'Unattributed older deliveries'), activity.delivered - delivery.automatic - delivery.quoted],
                [l('去重 / 超预算', 'Duplicates / over budget'), delivery.duplicate + ' / ' + delivery.blocked],
                [l('估算 tokens · 自动 / 手动', 'Estimated tokens · auto / manual'), delivery.auto + ' / ' + delivery.manual],
                [l('回复有重合 / 采样（含手动）', 'Reply overlap / samples (incl. manual)'), activity.overlap + ' / ' + activity.replies]
            ] : [
                [l('有明确反馈的解决占比', 'Resolved among known outcomes'), percent(resolved, answers)],
                [l('解决 / 部分 / 未解决', 'Resolved / partial / unresolved'), [resolved, partial, failed].join(' / ')],
                [l('候选采纳 / 无关 / 跳过', 'Notes used / irrelevant / skipped'), [activity.decisions?.used ?? 0, activity.decisions?.irrelevant ?? 0, activity.decisions?.skipped ?? 0].join(' / ')],
                [l('响应估算 tokens', 'Estimated response tokens'), delivery.mcp]
            ]} />
            <p className={hintClass + ' px-4 pb-4'}>{auto ? l('投递和文字重合不等于有用。', 'Delivery and text overlap do not prove usefulness.')
                : l('未反馈不算失败。计算召回率或误命中率还需要独立标注。', 'Silence is not failure. Recall and false positives require independent labels.')}</p>
        </SectionPanel>
        <SectionPanel title={<span className="flex items-center gap-2"><Layers3 size={16} aria-hidden />{l('记忆接口与组件', 'Memory interfaces and components')}</span>}>
            <Figures rows={[
                ['MemoryProvider.search', mode],
                [l('排序 / 原文核验', 'Ranking / evidence'), 'rankMemories → judgeAnswer'],
                ['SQLite FTS5 · BM25', current?.fts ? l('可用', 'Available') : current ? l('回退本地筛选', 'Local fallback') : '—'],
                [l('向量索引 / 活跃记忆', 'Indexed / active'), current ? current.indexed + ' / ' + current.active : '—'],
                [l('活跃 Provider', 'Active providers'), providerCount ? providerCount + ' · ' + providerNames : '—'],
                [l('权威 Provider', 'Canonical provider'), data.fabric?.canonical ?? '—'],
                ['MemoryEngine.search', data.engine ? on : l('未接外部引擎', 'No external engine')],
                ['Qdrant', current ? current.qdrant ? on : off : '—'],
                ['BGE Cross-Encoder · ONNX', state[data.reranker]],
                ['OpenViking', l('独立插件，不参与此检索', 'Separate plugin, outside this path')],
                ['Mem0', l('仅离线实验', 'Offline experiment only')]
            ]} />
            <details className="border-t border-[var(--app-divider)] px-4 py-3 text-sm">
                <summary className="cursor-pointer font-medium">{l('外部接口能做什么？', 'What can an engine do?')}</summary>
                <p className="mt-2 leading-6">{l(
                    'MemoryProvider.search 统一返回候选分数与状态。MemoryEngine.search 只接收问题、本次可见的原文和取消信号，只返回位置与分数。不能直接写入、批准或注入记忆。Hub 在返回前复查权限和版本。',
                    'MemoryProvider.search returns scores and status. MemoryEngine.search receives only the query, scoped texts and a cancellation signal. It returns positions and scores, not writes, approvals or injections. The Hub rechecks access and revisions.'
                )}</p>
            </details>
            <h3 className="bg-[var(--app-subtle-bg)] px-4 py-2 text-xs font-medium">{auto ? l('本版自动注入 · 实际路径', 'Auto · observed this revision') : l('本版主动搜索 · 实际路径', 'Agent search · observed this revision')}</h3>
            <Figures rows={[
                ['Runner · GGUF / OpenAI-compatible', m.gguf + ' / ' + m.compatible],
                [l('本地余弦 / Qdrant / 外部引擎', 'Local cosine / Qdrant / external engine'), [m.cosine, m.qdrant, m.external].join(' / ')],
                [l('重排文档对 / 失败请求', 'Rerank pairs / failed requests'), m.pairs + ' / ' + m.rerankFailed],
                [l('无需换位，跳过重排', 'No competing answers · skipped'), m.rerankSkipped],
                [l('重排平均耗时', 'Mean rerank latency'), mean(m.rerankMs, m.reranks)]
            ]} />
        </SectionPanel>
        <SectionPanel title={l('写入与本地检查', 'Writes and local checks')} action={<span className={hintClass}>{data.enabled ? l('已收集偏好', 'Collection on') : l('偏好收集关闭', 'Collection off')}</span>}>
            <Figures rows={[
                [l('Agent 写入 · 新建 / 已存在 / 转待审', 'Agent · created / existing / to review'), [activity.writes?.created ?? 0, activity.writes?.existing ?? 0, pending].join(' / ')],
                [l('最近一晚 · 复核 / 归档', 'Last run · reviewed / archived'), night ? [night.reviewed, night.discarded].join(' / ') : '—'],
                [l('最近一晚 · 退出 / 自测', 'Last run · retired / tested'), night ? night.retired + ' / ' + night.tested : '—'],
                [l('自测通过 · 主动 / 自动', 'Probe hits · search / auto'), night?.tested ? night.searchHits + ' / ' + night.autoHits : '—']
            ]} />
            <p className={hintClass + ' px-4 pb-4'}>{l('建议进入待审，明确保存意图才可直接写入。夜间仅做本地检查和清理，自测不计入真实检索。', 'Suggestions go to review. Direct saves need explicit intent. Overnight checks review candidates and stale notes; probes are not live searches.')}</p>
            <details className="px-4 pb-4 text-sm">
                <summary className="cursor-pointer font-medium">{l('夜间审核条件', 'Overnight review rules')}</summary>
                <p className="mt-2 leading-6">{l(
                    `只提取用户偏好，重复出现仍需确认。夜间只做本地统计、过期清理及最多 ${limits.trialLimit} 条历史记忆抽测。旧候选不自动转正，闲置 ${limits.candidateIdleDays} 天或被标记 ${limits.candidateMaxIrrelevant} 次不相关后退出。`,
                    `Only user preferences go to review, even if repeated. Nightly work is limited to local metrics, expiry and up to ${limits.trialLimit} legacy probes. Legacy candidates never graduate automatically and retire after ${limits.candidateIdleDays} idle days or ${limits.candidateMaxIrrelevant} irrelevant marks.`
                )}</p>
            </details>
        </SectionPanel>
    </>
}
