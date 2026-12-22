import type { UiKind } from '@hapi/protocol/operation'
import type { ToolCallBlock } from '@/chat/types'
import { hasFailedToolResult } from './toolResultStatus'

export function uiState(block: ToolCallBlock) {
    if (hasFailedToolResult(block)) return 'failed'
    if (block.tool.resultUnavailableAt != null) return 'unavailable'
    return block.tool.state === 'error' ? 'failed' : block.tool.state
}

function actionName(value: string, kind: UiKind) {
    if (/fill|(?:^|[._ ])type(?:_text|\b)|inserttext|paste|input_text/i.test(value)) return 'fill'
    if (/click|tap\b/i.test(value)) return 'click'
    if (/navigate|goto|createbrowsertab|new_page|open_tab|\.open\b/i.test(value)) return 'open'
    if (/getapp|gettab|select_page|focus|activate/i.test(value)) return kind === 'computer' ? 'switchApp' : 'switchTab'
    if (/press|key\b|key_down/i.test(value)) return 'key'
    if (/scroll|swipe/i.test(value)) return 'scroll'
    if (/drag/i.test(value)) return 'drag'
    if (/(?:^|[._ ])wait/i.test(value)) return 'wait'
    if (/screenshot|snapshot|getstate|visible_dom|read/i.test(value)) return kind === 'computer' ? 'inspectApp' : 'inspectPage'
    if (/close/i.test(value)) return 'close'
    return 'other'
}

// No JS, tool output, keystrokes, titles, form contents or URL parameters in the
// rendered history. Only navigation arguments and app selectors identify targets.
type Info = { action: ReturnType<typeof actionName>; target?: string; page?: string; changesTarget: boolean }
const cache = new WeakMap<ToolCallBlock, Info>()

// Match calls outside strings/comments. Preserve offsets to read only the literal
// argument of the last selector, never a URL supplied as form text.
function selector(code: string, masked: string, kind: UiKind) {
    const pattern = kind === 'computer' ? /\bcua\.getApp\s*\(/g
        : /\b(?:cua\.(?:getTab|getBrowser|createBrowserTab)|(?:goto|navigate)|(?:tab|page|browser)\.(?:open|close)|browser\.tabs\.(?:new|get))\s*\(/g
    let last: RegExpExecArray | null = null
    for (const match of masked.matchAll(pattern)) last = match
    if (!last) return undefined
    const args = code.slice(last.index + last[0].length).trimStart()
    if (kind === 'computer') return args.match(/^(["'])([^"'\\\n]{1,256})\1\s*[,)]/)?.[2] ?? ''
    if (/\.close|\.tabs\./.test(last[0])) return ''
    return args.match(/^(?:\{\s*["']?url["']?\s*:\s*|["'][\w-]+["']\s*,\s*)?(["'])(https?:\/\/[^'"\\\s]+)\1\s*[,})]/i)?.[2] ?? ''
}

export function uiInfo(block: ToolCallBlock, kind: UiKind): Info {
    const cached = cache.get(block)
    if (cached) return cached
    const { name, input } = block.tool
    const args = input as { code?: unknown; action?: unknown; url?: unknown; app?: unknown; appName?: unknown } | null
    const raw = typeof input === 'string' ? input : args?.code
    const code = typeof raw === 'string' ? raw.slice(0, 4096) : ''
    const masked = code.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|\x60(?:\\.|[^\x60\\])*(?:\x60|$)/g, s => ' '.repeat(s.length))
    const action = actionName(name + ' ' + (typeof args?.action === 'string' ? args.action.slice(0, 64) : '') + ' ' + masked, kind)
    const explicit = kind === 'browser' ? args?.url : args?.app ?? args?.appName
    const value = explicit ?? selector(code, masked, kind)
    const info: Info = { action, changesTarget: value !== undefined || ['open', 'switchTab', 'switchApp', 'close'].includes(action) }
    if (typeof value === 'string' && value && value.length <= 2048) {
        if (kind === 'browser') {
            try {
                const parsed = new URL(value)
                if (/^https?:$/.test(parsed.protocol) && /^[\w.:[\]-]+$/.test(parsed.hostname)) {
                    info.target = parsed.hostname
                    info.page = parsed.origin + parsed.pathname
                }
            } catch { /* Dynamic or malformed URL: keep the action only. */ }
        } else {
            const app = value.startsWith('/') ? value.match(/\/([^/]+)\.app$/i)?.[1] : value.trim()
            if (app && /^[\p{L}\p{N} ._+-]{1,60}$/u.test(app)) info.target = app
        }
    }
    cache.set(block, info)
    return info
}
