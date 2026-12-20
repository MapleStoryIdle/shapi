/**
 * Replay real Codex capability searches against the current SHAPI capability
 * backend. The historical result is an observed-result proxy gold label: it is
 * useful for regression, but it is not a manual semantic judgement.
 *
 * No prompt text or candidate rows are printed by default. The source SQLite
 * files stay local and are read-only. Use --show-failures only on a private
 * machine when inspecting individual cases is intentional. `--direct-source`
 * invokes the current source `createPlugins` backend against a local registry;
 * the default invokes the live SHAPI binary/session for a deployment check.
 */
import { Database } from 'bun:sqlite'
import { homedir } from 'node:os'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createCredentialVault } from '../src/modules/credentials'
import { createPlugins } from '../src/modules/cliPlugins'

type HistoryRow = {
    thread_id: string
    turn_id: string
    rollout_ordinal: number
    item_json: string
}

type Candidate = {
    kind?: string
    pluginId?: string
    actionId?: string
    serverName?: string
    name?: string
}

type Case = {
    text: string
    intents: string[]
    gold: Candidate[]
    occurrences: number
}

type ManualCase = {
    text: string
    intents?: string[]
    /** Candidate keys, for example cli:db/schema or skill:public-share. */
    gold: string[]
}

type SearchReply = {
    ok?: boolean
    items?: Candidate[]
    code?: string
}

type DirectBackend = ReturnType<typeof createPlugins>

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(name)
    return index >= 0 ? process.argv[index + 1] : undefined
}

function flag(name: string): boolean {
    return process.argv.includes(name)
}

function candidateKey(item: Candidate): string | null {
    if (item.kind === 'cli' || item.kind === 'cli-profile') {
        return item.pluginId ? `cli:${item.pluginId}/${item.actionId ?? '*'}` : null
    }
    if (item.kind === 'mcp') {
        return item.pluginId ? `mcp:${item.pluginId}` : item.serverName ? `mcp:${item.serverName}` : null
    }
    if (item.kind === 'skill') return item.name ? `skill:${item.name}` : null
    return null
}

function sameTarget(left: Candidate, right: Candidate): boolean {
    const leftKey = candidateKey(left)
    const rightKey = candidateKey(right)
    if (!leftKey || !rightKey) return false
    if (leftKey === rightKey) return true
    // A cli-profile is a provider-level hit. It is compatible with one of the
    // provider's action cards, but a different action is not interchangeable.
    if ((left.kind === 'cli-profile' || right.kind === 'cli-profile') &&
        left.pluginId && left.pluginId === right.pluginId) return true
    return false
}

function parseGoldTarget(value: string): Candidate {
    const match = /^(cli|mcp|skill):(.+)$/.exec(value)
    if (!match) throw Error(`Invalid manual gold target: ${value}`)
    if (match[1] === 'skill') return { kind: 'skill', name: match[2] }
    if (match[1] === 'mcp') return { kind: 'mcp', pluginId: match[2] }
    const slash = match[2].lastIndexOf('/')
    if (slash <= 0) throw Error(`Invalid CLI manual gold target: ${value}`)
    const pluginId = match[2].slice(0, slash)
    const actionId = match[2].slice(slash + 1)
    return { kind: actionId === '*' ? 'cli-profile' : 'cli', pluginId, ...(actionId !== '*' && { actionId }) }
}

function observedCandidates(itemJson: string): Candidate[] {
    try {
        const item = JSON.parse(itemJson) as {
            tool?: string
            arguments?: { kind?: string; text?: unknown; intents?: unknown }
            result?: { content?: Array<{ type?: string; text?: string }> }
        }
        if (item.tool !== 'memory_search' || item.arguments?.kind !== 'capability') return []
        const content = item.result?.content?.find(value => value.type === 'text')?.text
        if (!content) return []
        const reply = JSON.parse(content) as { items?: unknown }
        return Array.isArray(reply.items) ? reply.items.filter(value => value && typeof value === 'object') as Candidate[] : []
    } catch {
        return []
    }
}

function observedQuery(itemJson: string): { text: string; intents: string[] } | null {
    try {
        const item = JSON.parse(itemJson) as {
            tool?: string
            arguments?: { kind?: string; text?: unknown; intents?: unknown }
        }
        const text = item.arguments?.text
        if (item.tool !== 'memory_search' || item.arguments?.kind !== 'capability' || typeof text !== 'string' || !text.trim()) return null
        const intents = Array.isArray(item.arguments.intents)
            ? item.arguments.intents.filter((value): value is string => typeof value === 'string' && value.trim()).map(value => value.trim())
            : []
        return { text: text.trim(), intents }
    } catch {
        return null
    }
}

function loadCases(historyPath: string, statePath: string, cwd: string): Case[] {
    const state = new Database(statePath, { readonly: true })
    const threadIds = state.query<{ id: string }, [string]>('SELECT id FROM threads WHERE cwd = ?').all(cwd).map(row => row.id)
    state.close()
    if (!threadIds.length) return []

    const history = new Database(historyPath, { readonly: true })
    const placeholders = threadIds.map(() => '?').join(',')
    const rows = history.query<HistoryRow, string[]>(
        `SELECT thread_id, turn_id, rollout_ordinal, item_json
           FROM thread_items
          WHERE thread_id IN (${placeholders})
            AND item_type = 'mcpToolCall'
            AND item_json LIKE '%"tool":"memory_search"%'
            AND item_json LIKE '%"kind":"capability"%'
          ORDER BY created_at_ms ASC`,
    ).all(...threadIds)
    history.close()

    const cases = new Map<string, Case>()
    for (const row of rows) {
        const query = observedQuery(row.item_json)
        if (!query) continue
        const key = JSON.stringify([query.text, query.intents])
        const current = cases.get(key) ?? { ...query, gold: [], occurrences: 0 }
        current.occurrences++
        const seen = new Set(current.gold.map(candidateKey))
        for (const item of observedCandidates(row.item_json)) {
            const candidate = candidateKey(item)
            if (candidate && !seen.has(candidate)) {
                current.gold.push(item)
                seen.add(candidate)
            }
        }
        cases.set(key, current)
    }
    return [...cases.values()]
}

async function loadManualCases(path: string, observed: Case[]): Promise<Case[]> {
    const raw = JSON.parse(await Bun.file(path).text()) as unknown
    if (!Array.isArray(raw) || raw.length < 20) throw Error('Manual capability gold must contain at least 20 cases')
    const byQuery = new Map(observed.map(item => [JSON.stringify([item.text, item.intents]), item]))
    const byText = new Map<string, Case[]>()
    for (const item of observed) byText.set(item.text, [...(byText.get(item.text) ?? []), item])
    return raw.map((value, index) => {
        if (!value || typeof value !== 'object') throw Error(`Invalid manual gold case ${index + 1}`)
        const item = value as ManualCase
        if (typeof item.text !== 'string' || !Array.isArray(item.gold) || item.gold.some(target => typeof target !== 'string')) {
            throw Error(`Invalid manual gold case ${index + 1}`)
        }
        const requestedIntents = Array.isArray(item.intents) ? item.intents.filter(value => typeof value === 'string') : []
        const exact = byQuery.get(JSON.stringify([item.text.trim(), requestedIntents]))
        const source = exact ?? (requestedIntents.length ? undefined : byText.get(item.text.trim())?.sort((a, b) => b.occurrences - a.occurrences)[0])
        if (!source) throw Error(`Manual gold query was not observed in Codex history: ${item.text}`)
        return { text: item.text.trim(), intents: requestedIntents.length ? requestedIntents : source.intents,
            gold: item.gold.map(parseGoldTarget), occurrences: source.occurrences }
    })
}

async function search(bin: string | undefined, item: Case, limit: number, cwd: string, direct?: DirectBackend): Promise<SearchReply> {
    if (direct) {
        const reply = await direct.invoke(cwd, {
            op: 'search', text: item.text, ...(item.intents.length && { intents: item.intents }), limit
        }, () => true, { sessionId: 'capability-benchmark', directory: cwd }, 'codex') as SearchReply
        return reply
    }
    if (!bin) return { ok: false, code: 'missing_backend' }
    const args = ['plugin', 'search', item.text, '--limit', String(limit), '--json']
    for (const intent of item.intents) args.push('--intent', intent)
    const child = Bun.spawn([bin, ...args], { cwd, stdout: 'pipe', stderr: 'ignore' })
    const output = await new Response(child.stdout).text()
    const exitCode = await child.exited
    const jsonLine = output.trim().split(/\r?\n/).reverse().find(line => line.trim().startsWith('{'))
    if (!jsonLine) return { ok: false, code: `process_${exitCode}` }
    try { return JSON.parse(jsonLine) as SearchReply } catch { return { ok: false, code: 'invalid_json' } }
}

if (import.meta.main) {
    const historyPath = arg('--history') ?? join(homedir(), '.codex/thread_history_1.sqlite')
    const statePath = arg('--state') ?? join(homedir(), '.codex/state_5.sqlite')
    const cwd = arg('--cwd') ?? join(homedir(), 'IdeaProjects/github/hapi')
    const bin = arg('--bin') ?? join(homedir(), '.local/bin/shapi')
    const goldPath = arg('--gold')
    const directSource = flag('--direct-source')
    const limit = Math.max(1, Math.min(8, Number(arg('--limit') ?? 3)))
    const observed = loadCases(historyPath, statePath, cwd)
    if (!observed.length) throw Error('No real Codex capability calls found for the requested workspace')
    const cases = goldPath ? await loadManualCases(goldPath, observed) : observed
    let direct: DirectBackend | undefined
    let directScope: string | undefined
    if (directSource) {
        const projectMcp = join(homedir(), '.hapi/project-mcp')
        const scope = arg('--scope') ?? (await readdir(projectMcp, { withFileTypes: true }))
            .find(entry => entry.isDirectory())?.name
        if (!scope) throw Error('No local SHAPI project-mcp scope found for --direct-source')
        directScope = scope
        const vault = createCredentialVault(join(homedir(), '.hapi'), scope)
        direct = createPlugins(join(homedir(), '.hapi'), scope, vault, () => true,
            async () => ({ ok: false as const, code: 'NOT_AVAILABLE' }))
    }

    let positives = 0
    let recalled = 0
    let wrongTop = 0
    let negatives = 0
    let falseHits = 0
    let backendFailures = 0
    let backendItems = 0
    const failures: Array<{ kind: 'miss' | 'wrong-top' | 'false-hit'; text: string; expected: string[]; actual: string[] }> = []
    const started = performance.now()
    for (const item of cases) {
        const reply = await search(direct ? undefined : bin, item, limit, cwd, direct)
        const actual = reply.items ?? []
        backendItems += actual.length
        if (reply.ok !== true) backendFailures++
        if (item.gold.length) {
            positives++
            const hit = item.gold.some(expected => actual.some(candidate => sameTarget(expected, candidate)))
            if (hit) recalled++
            const expected = item.gold.map(candidateKey).filter((value): value is string => !!value)
            const actualKeys = actual.map(candidateKey).filter((value): value is string => !!value)
            if (actual[0] && !item.gold.some(expected => sameTarget(expected, actual[0]))) {
                wrongTop++
                if (failures.length < 20) failures.push({ kind: 'wrong-top', text: item.text, expected, actual: actualKeys })
            }
            if (!hit && failures.length < 20) failures.push({ kind: 'miss', text: item.text, expected, actual: actualKeys })
        } else {
            negatives++
            if (actual.length) {
                falseHits++
                if (failures.length < 20) failures.push({ kind: 'false-hit', text: item.text, expected: [], actual: actual.map(candidateKey).filter((value): value is string => !!value) })
            }
        }
    }

    const report = {
        source: 'codex-thread-history',
        gold: goldPath ? 'manual-codex-gold' : 'observed-capability-result-proxy',
        backend: direct ? `source:createPlugins:${directScope}` : bin,
        rawCalls: cases.reduce((sum, item) => sum + item.occurrences, 0),
        uniqueCases: cases.length,
        positives,
        negatives,
        recalled,
        recallAt3: positives ? recalled / positives : 0,
        wrongTop,
        wrongTopRate: positives ? wrongTop / positives : 0,
        falseHits,
        falseHitRate: negatives ? falseHits / negatives : 0,
        backendFailures,
        averageItems: cases.length ? backendItems / cases.length : 0,
        elapsedMs: Math.round(performance.now() - started)
    }
    console.log(JSON.stringify(report))
    if (flag('--show-failures')) for (const failure of failures) console.log(JSON.stringify(failure, null, 2))
    direct?.stop()
    if (backendFailures) process.exitCode = 1
}

