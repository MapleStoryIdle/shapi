// Run from repository root. Synthetic prompts only; no model or user data.
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MemoryInjections } from '../src/store/memoryInjections'
import { render, estimateTokens } from '../src/store/injectionPolicy'

const samples = [
    '本项目收尾时优先混合部署，不要自动提交代码。',
    '发版前执行 bun typecheck 和必需的单元测试。',
    '处理退款时，核对原订单号和支付渠道，重复申请只做一次处理。',
    'Use read-only mode for production. Never change live customer records.',
    '抽屉标题在左边，操作按钮放右边，适配深色模式。',
    'Check order_id before writing to billing_events. Keep the API idempotent.',
    '移动端只展示 5 条记录，按最后一次修改时间倒序排列。',
    '⚠️ 保留用户选择，不要静默切换到 main 分支。'
]
const repeated = process.argv.includes('--repeat')
const baseline = process.argv.includes('--baseline')
const prompts = Array.from({ length: 500 }, (_, i) => {
    const group = Math.floor(i / 10)
    const key = repeated ? 0 : i % 10 < 6 ? group : i + 100
    return [samples[key % samples.length] + ' #' + key]
})
const before = prompts.map(render)
const prompt = '请检查下一步'
const delta = (text: string) => estimateTokens(prompt + text) - estimateTokens(prompt)
const total = (texts: string[]) => texts.reduce((sum, text) => sum + delta(text), 0)
const dir = mkdtempSync(join(tmpdir(), 'shapi-injection-'))
const file = join(dir, 'test.sqlite')
const db = new Database(file)
try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;
        CREATE TABLE messages(session_id TEXT, local_id TEXT PRIMARY KEY, text TEXT, invoked_at INTEGER)`)
    const meter = new MemoryInjections(db)
    const insert = db.query('INSERT INTO messages VALUES (?,?,?,NULL)')
    const ack = db.query('UPDATE messages SET invoked_at=? WHERE local_id=?')
    const send = db.transaction((id: string, notes: string[], input: string) => {
        const text = baseline ? input + render(notes) : meter.reserve({
            owner: 'bench', epoch: '', channel: 's:chat', localId: id, input, budget: 'balanced',
            candidates: notes.map(text => ({ text, scope: 'project', id }))
        })
        insert.run('chat', id, text)
        return text.slice(input.length)
    })
    const after: string[] = []
    const times: number[] = []
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    Bun.gc(true)
    const rss = process.memoryUsage.rss()
    let peak = rss
    const cpu = process.cpuUsage()
    for (const [i, notes] of prompts.entries()) {
        const start = performance.now()
        const id = String(i)
        const suffix = send(id, notes, prompt)
        ack.run(Date.now(), id)
        if (!baseline) meter.consume('s:chat', [id], Date.now())
        times.push(performance.now() - start)
        after.push(suffix)
        if (i % 10 === 9) peak = Math.max(peak, process.memoryUsage.rss())
    }
    const elapsed = process.cpuUsage(cpu)
    const walKiB = statSync(file + '-wal').size / 1024
    Bun.gc(true)
    const mb = (n: number) => Math.round((n - rss) / 10485.76) / 100
    const retainedMiB = mb(process.memoryUsage.rss())
    const sorted = times.sort((a, b) => a - b)
    const delivered = after.filter(Boolean)
    const result = db.query('SELECT sum(auto) tokens,sum(avoided) avoided FROM memory_injection_daily').get()
    console.error(JSON.stringify({ repeated, baseline, count: prompts.length, before: total(before), after: total(after),
        delivered: delivered.length, p95: sorted[474], cpuMs: (elapsed.system + elapsed.user) / 1000,
        peakMiB: mb(peak), retainedMiB, walKiB, result }))
    if (process.argv.includes('--samples')) console.log(JSON.stringify(delivered.map(text =>
        [text, delta(text), baseline ? 0 : 160])))
} finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
}
