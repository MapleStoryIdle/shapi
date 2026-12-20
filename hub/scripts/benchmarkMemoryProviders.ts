// Isolated OSS SDK experiment; never imported by the Hub. See 03-memory.md.
// Only curated fixtures, not user data. Both engines replay the same vectors.
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { selectNotes, type Candidate } from '../src/store/injectionPolicy'
import { GrowthStore } from '../src/store/growth'
import { semanticWinner } from '../src/store/adaptiveMemory'
import type { MemoryEngine } from '../src/store/memoryProvider'
import { actionHoldout, actionNotes, contrast, contrastHoldout, facetNotes, holdout, injectionHoldout, injectionNotes, mediaHoldout,
    notes as originalNotes, pairedHoldout, providerHoldout, scenarios, transferHoldout, transferNotes } from './memoryScenarios'

const fixtures: Record<string, { notes: string[]; splits: Record<string, [string, number][]> }> = {
    base: { notes: originalNotes, splits: { scenarios, holdout, contrast, contrastHoldout, pairedHoldout } },
    '--actions': { notes: actionNotes, splits: { actionHoldout } },
    '--facets': { notes: facetNotes, splits: { providerHoldout, mediaHoldout } },
    '--injection': { notes: injectionNotes, splits: { injectionHoldout } },
    '--transfer': { notes: transferNotes, splits: { transferHoldout } }
}
const flags = process.argv.slice(2).filter(arg => arg.startsWith('--') && Object.hasOwn(fixtures, arg))
if (flags.length > 1) throw Error('Choose only one fixture')
const { notes, splits } = fixtures[flags[0] ?? 'base']
const samples = Object.values(splits).flat()
// Mem0 may request separate entity embeddings, even with infer:false.
const inputs = [...notes, ...samples.map(([q]) => q), 'MFA']
if (process.argv[2] === '--inputs') {
    console.log(JSON.stringify(inputs))
    process.exit(0)
}

const root = resolve(process.argv[2])
const sdk = join(root, 'node_modules/mem0ai')
z.object({ version: z.literal('3.3.1') }).parse(await Bun.file(join(sdk, 'package.json')).json())
const vectors = z.record(z.string(), z.array(z.number().finite()).min(8).max(2048))
    .parse(await Bun.file(process.argv[3]).json())
const dimension = vectors[notes[0]]?.length
if (!dimension || inputs.some(text => vectors[text]?.length !== dimension)) throw Error('Incomplete embedding cache')

const matches = z.object({
    results: z.array(z.object({ memory: z.string(), score: z.number().finite() })).max(32)
})
type Sdk = {
    add(text: string, options: { userId: string; infer: false }): Promise<unknown>
    search(query: string, options: { filters: { user_id: string }; topK: number }): Promise<unknown>
}

async function load(dir: string, baseURL: string) {
    // Alias only inside this disposable build. Never monkeypatch Hub imports.
    const shim = join(dir, 'sqlite.ts')
    writeFileSync(shim, "export { Database as default } from 'bun:sqlite'")
    const build = await Bun.build({
        entrypoints: [join(sdk, 'dist/oss/index.mjs')], target: 'bun', packages: 'external', outdir: dir,
        plugins: [{ name: 'mem0-sqlite', setup(builder) {
            builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: shim }))
        } }]
    })
    if (!build.success) throw Error('Could not build isolated Mem0 SDK')
    process.env.MEM0_TELEMETRY = 'false'
    const { Memory } = await import(join(dir, 'index.js')) as { Memory: new (config: unknown) => Sdk }
    const model = { provider: 'openai', config: { apiKey: 'fixture', model: 'replay', baseURL } }
    const memory = new Memory({ disableHistory: true, embedder: model, llm: model,
        vectorStore: { provider: 'memory', config: { dimension, dbPath: ':memory:' } } })
    for (const text of notes) await memory.add(text, { userId: 'fixture', infer: false })
    return memory
}

let requests = 0
let incomplete = false
const service = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (new URL(req.url).pathname !== '/v1/embeddings') return new Response(null, { status: 404 })
    const { input } = z.object({ input: z.union([z.string(), z.array(z.string())]) }).parse(await req.json())
    const texts = typeof input === 'string' ? [input] : input
    if (texts.some(t => !vectors[t])) {
        incomplete = true
        return new Response(null, { status: 400 })
    }
    requests++
    return Response.json({ data: texts.map((text, index) => ({ index, embedding: vectors[text] })) })
} })

// Capture only the top SDK candidate, not an alternative injection policy.
const first = new Map<string, { text: string; passesScore: boolean }>()
async function replay(name: 'local' | 'semantic' | 'mem0', mode: 'mcp' | 'auto', engine?: MemoryEngine) {
    first.clear()
    const db = new Database(':memory:')
    const store = new GrowthStore(db, '', engine)
    const owner = { namespace: 'fixture', workspaceId: crypto.randomUUID(), userId: 1 }
    const project = { machineId: 'test', path: '/fixture' }
    const context = { path: project.path }
    try {
        store.apply(owner, { action: 'enable', enabled: true })
        store.apply(owner, { action: 'retrieval', backend: name === 'local' ? 'local' : 'semantic', auto: true })
        for (const text of notes) store.apply(owner, { action: 'remember', text, project, scope: 'project' }, Date.now(), context)
        if (store.view(owner).retrieval?.active !== notes.length) throw Error('Incomplete fixture')
        const run = async (q: string) => {
            let candidates: Candidate[] = []
            const answer = await store.recall(owner, project, context, q, mode, async ({ texts }) => {
                requests++
                return { model: 'a'.repeat(64), vectors: texts.map(t => vectors[t]) }
            }, mode === 'auto' ? new AbortController().signal : undefined, hits => { candidates = hits })
            if (!answer) throw Error('Missing result')
            if (mode === 'mcp') return answer.items
            // Each prompt starts with a fresh history. Include actual injection budget and duplicate filtering.
            if (candidates.length > 1) throw Error('Unexpected automatic fan-out')
            return selectNotes(q, candidates, 'balanced', [], []).notes ? candidates : []
        }
        for (let i = 0; i < Math.ceil(notes.length / 12); i++) await run(samples[0][0])
        if (name === 'semantic' && store.view(owner).retrieval?.indexed !== notes.length) throw Error('Incomplete index')
        for (const [split, cases] of Object.entries(splits)) {
            let positive = 0, top = 0, wrongTop = 0, falseHits = 0, suppressedTop = 0, belowAdmission = 0
            const times: number[] = []
            requests = 0
            const before = process.resourceUsage()
            for (const [q, target] of cases) {
                const start = performance.now()
                const items = await run(q)
                times.push(performance.now() - start)
                if (process.argv.includes('--diagnose') && split === 'contrast' && items.length) {
                    console.error(name, mode, q, '→', items.map(i => notes.indexOf(i.text)))
                }
                if (target < 0) falseHits += Number(items.length > 0)
                else {
                    positive++
                    const correct = items[0]?.text === notes[target]
                    top += Number(correct)
                    wrongTop += Number(!correct && items.length > 0)
                    const candidate = first.get(q)
                    if (!correct && candidate?.text === notes[target]) {
                        suppressedTop++
                        if (!candidate.passesScore) belowAdmission++
                    }
                }
            }
            const after = process.resourceUsage()
            if (incomplete || store.view(owner).retrieval?.status === 'fallback') throw Error('Provider failed; not a valid comparison')
            times.sort((a, b) => a - b)
            console.log(name, mode, split, JSON.stringify({ top, positive, wrongTop, falseHits, negatives: cases.length - positive, requests,
                recallAt1: positive ? top / positive : null,
                falseHitRate: positive < cases.length ? falseHits / (cases.length - positive) : null,
                ...(engine ? { suppressedTop, belowAdmission } : {}),
                p95Ms: +times[Math.ceil(times.length * .95) - 1].toFixed(3),
                cpuMs: (after.userCPUTime + after.systemCPUTime - before.userCPUTime - before.systemCPUTime) / 1000,
                reads: after.fsRead - before.fsRead, writes: after.fsWrite - before.fsWrite }))
        }
    } finally { db.close() }
}

const dir = mkdtempSync(join(root, 'mem0-bench-'))
try {
    const memory = await load(dir, service.url.href + 'v1')
    for (const mode of ['mcp', 'auto'] as const) {
        await replay('local', mode)
        await replay('semantic', mode)
        await replay('mem0', mode, { async search({ query, documents }) {
            // Preloaded single synthetic scope only. No production mirroring.
            const result = matches.parse(await memory.search(query, { filters: { user_id: 'fixture' }, topK: 32 }))
            if (result.results.length !== notes.length) throw Error('Incomplete SDK search')
            const scores = new Map(result.results.map(hit => [hit.memory, hit.score]))
            first.set(query, { text: result.results[0].memory, passesScore: !!semanticWinner(scores, mode === 'auto') })
            return result.results.map(hit => ({ position: documents.indexOf(hit.memory), score: hit.score }))
        } })
    }
} finally {
    service.stop(true)
    rmSync(dir, { recursive: true, force: true })
}
