import { createHash } from 'node:crypto'
import { keywords } from './capabilityIndex'

// Only public identifiers can leave the local help index. Never retain raw help.
export function publicName(value: string) {
    return /^[+A-Za-z][A-Za-z0-9_.-]{1,47}$/.test(value)
        && !/^(?:help|version|completion|example|usage|options?|commands?)$|password|secret|api[_-]?key|bearer|token|^sk-|[a-f0-9]{16}|\d{8}/i.test(value)
}

export type HelpEntry = { name: string; terms: string[] }

// Read command tables, not prose, option values, snippets or examples. In
// particular, argparse prints option choices AND subcommands in braces.
export function helpEntries(output: string): HelpEntry[] {
    const entries = new Map<string, HelpEntry>()
    let section: 'commands' | 'positional' | undefined
    let choices: Set<string> | undefined
    function add(name: string, purpose?: string) {
        if (!publicName(name) || !entries.has(name) && entries.size >= 64) return
        const terms = new Set<string>()
        if (purpose && !purpose.includes('--') && !purpose.includes('://') && !purpose.includes('=')) {
            for (const term of keywords(purpose.slice(0, 160))) {
                if (publicName(term) || /^[\p{Script=Han}]{2}$/u.test(term)) terms.add(term)
                if (terms.size === 16) break
            }
        }
        if (terms.size || !entries.has(name)) entries.set(name, { name, terms: [...terms] })
    }
    for (const line of output.slice(0, 32768).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/, 512)) {
        if (!line.trim()) continue
        const header = /^\s*(?:(?:available|main|core|common|other|global)\s+)?(?:subcommands|commands|子命令|可用命令|命令)\s*(?:[:：]\s*(.*))?$/i.exec(line)
        if (header) {
            section = 'commands'
            for (const name of header[1]?.split(/[ ,|]+/, 64) ?? []) add(name)
        } else if (/^\s*(?:positional arguments|位置参数)\s*[:：]\s*$/i.test(line)) {
            section = 'positional'
            choices = undefined
        } else if (/^\s*(?:usage|用法)[:：]/i.test(line)) {
            for (const name of /(?:^|\s)\{([\w.,+-]+)\}(?=\s+\.{3}|$)/.exec(line)?.[1].split(',', 64) ?? []) add(name)
            section = undefined
        } else if (section) {
            const group = section === 'positional' && /^\s+\{([\w.,+-]+)\}\s*$/.exec(line)
            if (group) {
                choices = new Set(group[1].split(',', 64))
                for (const name of choices) add(name)
                continue
            }
            const item = /^\s+([+\w.-]+)(?:,|:|\s|$)\s*(.*)$/.exec(line)
            if (!item) section = undefined
            else if (section === 'commands' || choices?.has(item[1])) add(item[1], item[2])
        }
    }
    return [...entries.values()]
}

export function helpNames(output: string) {
    return helpEntries(output).map(entry => entry.name)
}

export function nameChanges(before: readonly string[], after: readonly string[]) {
    const prev = new Set(before), next = new Set(after)
    const added = [...next].filter(n => !prev.has(n))
    const removed = [...prev].filter(n => !next.has(n))
    return { added: added.slice(0, 5), removed: removed.slice(0, 5), truncated: added.length > 5 || removed.length > 5 }
}

type Pages = Map<string, HelpEntry[]>

// Compare only like-for-like help pages. Missing child pages are unknown,
// not deleted commands. Keep the prior snapshot out of the search index.
function comparePages(previous: Pages, current: Pages) {
    const added: string[] = [], removed: string[] = [], changed: string[] = [], unchecked: string[] = []
    const path = (key: string, name: string) => key ? key + ' ' + name : name
    for (const [key, page] of previous) {
        const next = current.get(key)
        if (!next) {
            // Do not instruct an agent to run removed subcommands.
            const parents = key.split(' ')
            if (key && parents.every((name, i) => {
                const parent = current.get(parents.slice(0, i).join(' '))
                return !parent || parent.some(entry => entry.name === name)
            })) unchecked.push(key)
            continue
        }
        const prior = new Map(page.map(e => [e.name, e.terms.join(' ')]))
        const names = new Set(next.map(e => e.name))
        for (const entry of next) {
            if (!prior.has(entry.name)) added.push(path(key, entry.name))
            else if (prior.get(entry.name) !== entry.terms.join(' ')) changed.push(path(key, entry.name))
        }
        for (const name of prior.keys()) if (!names.has(name)) removed.push(path(key, name))
    }
    return { added: added.slice(0, 5), removed: removed.slice(0, 5), changed: changed.slice(0, 5),
        unchecked, truncated: [added, removed, changed].some(group => group.length > 5) }
}

export type CliSnapshot = Observation & {
    entries: HelpEntry[]
    fingerprint: string
    changes: ReturnType<typeof comparePages>
    root: boolean
    upgraded: boolean
}

export type Observation = { names: string[]; checkedAt: number; added: string[] }
export function observation(names: string[], previous?: Observation): Observation {
    const prior = new Set(previous?.names)
    const unique = [...new Set(names)].slice(0, 96)
    const same = previous && unique.length === prior.size && unique.every(n => prior.has(n))
    if (same) return previous
    return { names: unique, checkedAt: Date.now(),
        added: previous ? unique.filter(n => !prior.has(n) && n.length <= 64).slice(0, 5) : [] }
}
export function indexStatus(row?: Observation) {
    return row && { checkedAt: row.checkedAt, count: row.names.length, added: row.added }
}

// Per revision, root plus at most eight help pages. Never concatenate a new
// root with stale subcommands from an earlier binary.
export function cliObservations(invalidate: (id: string) => void) {
    const rows = new Map<string, { revision: number; pages: Pages; baseline: Pages; value: CliSnapshot }>()
    return {
        read(id: string, revision: number) {
            const row = rows.get(id)
            return row?.revision === revision ? row.value : undefined
        },
        hasRoot(id: string, revision: number) {
            const row = rows.get(id)
            return row?.revision === revision && row.pages.has('')
        },
        record(id: string, revision: number, args: string[], text: string, refreshRoot = false) {
            if (args.at(-1) !== '--help' || args.length > 5 || !args.slice(0, -1).every(publicName)) return
            const key = args.slice(0, -1).join(' ')
            const prev = rows.get(id)
            const pages: Pages = new Map(prev?.revision === revision ? prev.pages : undefined)
            if (key && !pages.has(key) && pages.size >= (pages.has('') ? 9 : 8)) return
            const page = helpEntries(text)
            if ((!refreshRoot || key || pages.size === 1) && JSON.stringify(pages.get(key)) === JSON.stringify(page)) return
            // Updating a parent invalidates only its descendants.
            if (pages.has(key)) {
                for (const child of pages.keys()) if (!key || child.startsWith(key + ' ')) pages.delete(child)
            }
            pages.set(key, page)
            const entries = [...pages.values()].flat().slice(0, 96)
            const observed = observation(entries.map(entry => entry.name), prev?.value)
            const baseline = prev?.revision === revision ? new Map(prev.baseline) : new Map(prev?.pages)
            if (!baseline.has(key) && (!key || baseline.size < (baseline.has('') ? 9 : 8))) baseline.set(key, page)
            const fingerprint = createHash('sha256').update(JSON.stringify([revision,
                [...pages].sort(([a], [b]) => a.localeCompare(b))])).digest('hex')
            const value = { ...observed, checkedAt: Date.now(), entries, fingerprint,
                root: !!pages.get('')?.length, upgraded: !!prev && (prev.revision !== revision || prev.value.upgraded),
                changes: comparePages(baseline, pages) }
            if (!prev && rows.size >= 128) rows.delete(rows.keys().next().value!)
            rows.set(id, { revision, pages, baseline, value })
            invalidate(id)
        },
        accept(id: string, fingerprint: string) {
            const row = rows.get(id)
            if (!row || row.value.fingerprint !== fingerprint) return
            row.baseline = row.pages
            row.value = { ...row.value, upgraded: false, changes: comparePages(row.pages, row.pages) }
        },
        delete(id: string) { rows.delete(id) }
    }
}

// One background task per Runner process; never build a queue from many sessions.
// A skipped source gets another chance on its next authorized use.
let busy = false
export async function tryIndex(work: () => Promise<void>) {
    if (busy) return
    busy = true
    try { await work() } catch { /* discovery must not change an operation's result */ }
    finally { busy = false }
}
