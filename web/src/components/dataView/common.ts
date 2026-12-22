import { useTranslation } from '@/lib/use-translation'
import { cellText, parseJson, type DataRow } from '@hapi/protocol/dataView'

export function useWords() {
    const { locale } = useTranslation()
    return (zh: string, en: string) => locale === 'zh-CN' ? zh : en
}
export const btn = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-xl px-3 text-sm font-medium text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-40'
export const tab = btn + ' aria-pressed:bg-[var(--app-link)] aria-pressed:text-[var(--app-button-text)]'
export const field = 'ios-form-control min-h-11 min-w-0 [&:is(select)]:min-h-11! px-3 text-base'
export const searchField = 'ios-input-shell flex min-h-11 min-w-0 items-center gap-2 px-3 text-base'
export const bar = 'flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]'
export const muted = 'text-[var(--app-hint)]'
export const panel = 'rounded-2xl border border-[var(--app-border)] bg-[var(--app-bg)]'
export const colors = ['var(--app-link)', '#0d9488', '#d97706', '#a855f7']

export function nested(v: unknown): unknown {
    if (typeof v === 'string' && /^[\s]*[[{]/.test(v)) {
        try { return parseJson(v) } catch { /* keep the original value */ }
    }
    return v
}

export function saveFile(name: string, format: 'json' | 'csv', value: string) {
    const url = URL.createObjectURL(new Blob([format === 'csv' ? '\uFEFF' : '', value], {
        type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json'
    }))
    const link = document.createElement('a')
    link.href = url
    link.download = name.replace(/[/\\:*?"<>|]/g, '_') + '.' + format
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 5_000)
}

export function formatCell(row: DataRow, key: string) {
    const value = Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined
    return value == null ? value === null ? 'null' : '—' : cellText(value)
}

export type Actions = { table?: (rows: unknown[]) => void; copy: (text: string) => void; ask?: (value: unknown, path?: string) => void }
