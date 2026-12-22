// Data, not commands: only identifiers in structural positions can enter the
// secondary index. No flag values, descriptions, examples or tool arguments.
export function publicName(value: string) {
    return /^[+A-Za-z][A-Za-z0-9_.-]{1,47}$/.test(value)
        && !/^(?:help|version|completion|example|usage|options?|commands?)$|password|secret|api[_-]?key|bearer|token|^sk-|[a-f0-9]{16}|\d{8}/i.test(value)
}

export function helpNames(output: string) {
    const names = new Set<string>()
    const add = (name: string) => { if (names.size < 64 && publicName(name)) names.add(name) }
    let section = false
    for (const line of output.slice(0, 32768).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/, 512)) {
        const header = /^\s*(?:(?:available|main|core|other|global)\s+)?(?:subcommands|commands|子命令|可用命令|命令)\s*[:：]\s*(.*)$/i.exec(line)
        if (header) {
            section = true
            for (const name of header[1].split(/[ ,|]+/, 64)) add(name)
        } else if (/^\s*(?:usage|用法)[:：]/i.test(line)) {
            for (const name of /\{([\w.,+-]+)\}/.exec(line)?.[1].split(',') ?? []) add(name)
            section = false
        } else if (section && line.trim()) {
            const item = /^\s+([+\w.-]+)(?:,|:|\s|$)/.exec(line)
            if (item) add(item[1])
            else section = false
        }
        if (names.size === 64) break
    }
    return [...names]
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
    const rows = new Map<string, { revision: number; pages: Map<string, string[]>; value: Observation }>()
    return {
        read(id: string, revision: number) {
            const row = rows.get(id)
            return row?.revision === revision ? row.value : undefined
        },
        record(id: string, revision: number, args: string[], text: string) {
            if (args.at(-1) !== '--help' || args.length > 5 || !args.slice(0, -1).every(publicName)) return
            const key = args.slice(0, -1).join(' ')
            const prev = rows.get(id)
            const pages = prev?.revision === revision ? prev.pages : new Map<string, string[]>()
            const names = helpNames(text)
            if (!key && pages.has('') && pages.get('')!.join() !== names.join()) pages.clear()
            if (key && !pages.has(key) && pages.size >= 9) return
            const changed = pages.get(key)?.join() !== names.join()
            pages.set(key, names)
            const value = observation([...pages.values()].flat(), prev?.value)
            if (!prev && rows.size >= 128) rows.delete(rows.keys().next().value!)
            rows.set(id, { revision, pages, value })
            if (changed) invalidate(id)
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
