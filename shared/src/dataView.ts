import { DATA_VIEW_LIMIT, type DataCard, type DataImport, type DataPage, type DataQuery } from './schemas'

export const PAGE_ROWS = 100
export const MAX_VIEW_ROWS = 50_000
export type DataRow = Record<string, unknown>
export type ParsedData = { root: unknown; rows: DataRow[]; columns: string[]; total: number }
export const isRow = (v: unknown): v is DataRow => !!v && typeof v === 'object' && !Array.isArray(v)
export const cellText = (v: unknown): string => v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v)
export const cell = (row: DataRow, name: string) => Object.prototype.hasOwnProperty.call(row, name) ? row[name] : undefined

// Quote only bare, unsafe integers, never number-like substrings inside JSON strings.
export function parseJson(source: string): unknown {
    const safe = source.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g, token =>
        /^-?[1-9]\d{15,}$/.test(token) && !Number.isSafeInteger(Number(token)) ? '"' + token + '"' : token)
    const root: unknown = JSON.parse(safe)
    let nodes = 0
    function check(v: unknown, depth: number) {
        if (depth > 64 || ++nodes > 600_000 || (typeof v === 'number' && !Number.isFinite(v))) throw Error('Data too complex')
        if (v && typeof v === 'object') for (const child of Object.values(v)) check(child, depth + 1)
    }
    check(root, 0)
    return root
}

function csv(source: string): DataRow[] {
    const rows: DataRow[] = []
    let header: string[] = [], fields: string[] = [], value = '', quoted = false, ended = false
    for (let i = 0; i <= source.length; i++) {
        const ch = source[i] ?? '\n'
        if (quoted) {
            if (ch !== '"') value += ch
            else if (source[i + 1] === '"') { value += '"'; i++ }
            else { quoted = false; ended = true }
        } else if (ch === ',' || ch === '\r' || ch === '\n') {
            if (ch !== ',' && !fields.length && !value && !ended) continue
            fields.push(value)
            if (fields.length > 256) throw Error('Too many columns')
            value = ''
            ended = false
            if (ch === ',') continue
            if (!header.length) {
                header = fields.map(key => key.trim())
                if (header.some(key => !key) || new Set(header).size !== header.length) throw Error('Invalid header')
            } else {
                if (fields.length !== header.length || rows.length * header.length >= 600_000) throw Error('Invalid CSV')
                rows.push(Object.fromEntries(header.map((key, j) => [key, fields[j]])))
            }
            fields = []
        } else if (!value && !ended && ch === '"') quoted = true
        else if (ended || ch === '"') throw Error('Invalid quote')
        else value += ch
    }
    if (quoted || !rows.length) throw Error('Invalid CSV')
    return rows
}

export function toCsv(rows: DataRow[], columns: string[]): string {
    const quote = (v: unknown) => {
        const text = cellText(v)
        const guard = typeof v === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(text) ? "'" : ''
        return '"' + guard + text.replace(/"/g, '""') + '"'
    }
    return [columns.map(quote).join(','), ...rows.map(row => columns.map(key => quote(cell(row, key))).join(','))].join('\r\n')
}

export function parseData(input: Pick<DataImport, 'format' | 'source' | 'primaryColumns'>): ParsedData {
    if (new TextEncoder().encode(input.source).length > DATA_VIEW_LIMIT) throw Error('Too large')
    const raw = input.source.replace(/^\uFEFF/, '')
    const root = input.format === 'json' ? parseJson(raw) : csv(raw)
    if (!Array.isArray(root) && !isRow(root)) throw Error('Expected an object or array')
    const list = Array.isArray(root) ? root : [root]
    const rows = list.slice(0, MAX_VIEW_ROWS).map(item => isRow(item) ? item : { value: item })
    const keys = new Set<string>()
    for (const row of rows) for (const key of Object.keys(row)) {
        if (!key || key.length > 256 || (keys.size >= 256 && !keys.has(key))) throw Error('Invalid column')
        keys.add(key)
    }
    const first = (input.primaryColumns ?? []).filter(key => keys.has(key))
    return { root, rows, columns: [...new Set([...first, ...keys])], total: list.length }
}

export function numeric(v: unknown): number | null {
    if (typeof v === 'number') return v
    if (typeof v !== 'string' || !/^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/.test(v)) return null
    return Number(v)
}

export function axes(data: ParsedData, groupBy?: string) {
    const sample = data.rows.slice(0, 40)
    const measures = data.columns.filter(key => !/(^id$|_id$|Id$|编号|单号|时间戳)/.test(key)
        && sample.some(row => numeric(cell(row, key)) !== null)
        && sample.every(row => cell(row, key) == null || numeric(cell(row, key)) !== null))
    const labels = data.columns.filter(k => !measures.includes(k))
    const group = (groupBy && data.columns.includes(groupBy) ? groupBy : null)
        ?? labels.find(k => /date|time|日期|月份|时间|状态|原因|status|category|reason/i.test(k))
        ?? labels.find(k => !/(id|编号|单号)$/i.test(k)) ?? data.columns[0]
    return { group, measures: groupBy ? [] : measures.filter(k => k !== group).slice(0, 3) }
}

export function matching(data: ParsedData, query: DataQuery) {
    const search = query.search?.trim().toLowerCase()
    const result = data.rows.map((row, index) => ({ row, index })).filter(({ row }) => {
        if (search && !Object.values(row).some(v => cellText(v).toLowerCase().includes(search))) return false
        return !query.filters?.some(f => {
            const v = cellText(cell(row, f.key))
            return f.exact ? v !== f.value : !v.toLowerCase().includes(f.value.toLowerCase())
        })
    })
    const key = query.sort
    if (key) result.sort((a, b) => {
        const x = cell(a.row, key), y = cell(b.row, key)
        const l = numeric(x), r = numeric(y)
        const cmp = l !== null && r !== null ? l - r : cellText(x).localeCompare(cellText(y))
        return (query.desc ? -cmp : cmp) || a.index - b.index
    })
    return result
}

export function queryData(data: ParsedData, query: DataQuery, groupBy?: string): DataPage {
    const matches = matching(data, query)
    const defaults = axes(data, groupBy)
    const group = query.group ?? defaults.group
    const measures = query.measures ?? defaults.measures
    const series = new Map<string, number[]>()
    let moreGroups = false
    if (group) for (const { row } of matches) {
        const label = cellText(cell(row, group))
        if (label.length > 128 || (series.size >= 100 && !series.has(label))) { moreGroups = true; continue }
        const values = series.get(label) ?? Array<number>(measures.length || 1).fill(0)
        if (!measures.length) values[0]++
        else measures.forEach((k, i) => { values[i] += numeric(cell(row, k)) ?? 0 })
        series.set(label, values)
    }
    const offset = query.offset ?? 0
    return { count: matches.length, rows: matches.slice(offset, offset + PAGE_ROWS), group, measures, moreGroups,
        series: [...series].map(([label, values]) => ({ label, values })) }
}

export function dataCard(input: DataImport, data: ParsedData, id: string, sessionId: string | null): DataCard {
    const { source, ...options } = input
    const { series, group, measures, moreGroups } = queryData(data, {}, input.groupBy)
    const chart = !!input.groupBy || (data.rows.length > 1 && !!group && !!measures.length &&
        (/date|time|日期|时间|月份|month/i.test(group) || (data.columns.length <= 4 && measures.some(k => /count|total|percent|sum|数量|次数|合计|总额|比例|占比/i.test(k)))))
    const view = input.view && input.view !== 'auto' ? input.view : chart ? 'chart'
        : !Array.isArray(data.root) && Object.values(data.rows[0]).some(v => v && typeof v === 'object') ? 'json'
        : data.rows.length === 1 ? 'detail' : 'table'
    return { ...options, id, sessionId, view, createdAt: Date.now(), favorite: false, count: data.rows.length,
        totalRows: Math.max(data.total, input.totalRows ?? 0), columns: data.columns,
        previewGroup: group,
        preview: (chart || view === 'chart') && !moreGroups ? series.slice(0, 5).map(s => ({ label: s.label, value: s.values[0] })) : [] }
}
