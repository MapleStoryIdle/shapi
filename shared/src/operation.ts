import { isRemoteTerminal, remoteCommand } from './remoteCommand'

export type UiKind = 'browser' | 'computer'
export type OperationKind = 'remote' | UiKind

const browserTool = /^(?:mcp__)?(?:playwright(?:__|\.)browser_|chrome[-_]devtools(?:__|\.))/i
const computerTool = /^(?:mcp__)?computer_use(?:__|\.)computer$/i
const jsTool = /^(?:(?:mcp__)?(?:cua_repl|node_repl)(?:__|\.))?js$/i

export function isOperationTool(name: string) {
    return isRemoteTerminal(name) || browserTool.test(name) || computerTool.test(name) || jsTool.test(name)
}

// Classify only explicit control APIs. Ignore outputs and literal strings in JS:
// inspecting a page's source or printing a snippet isn't controlling a device.
export function uiOperation(name: string, input: unknown): UiKind | null {
    if (browserTool.test(name)) return 'browser'
    if (computerTool.test(name)) return 'computer'
    if (!jsTool.test(name)) return null
    const args = input as { code?: unknown; title?: unknown } | null
    const raw = typeof input === 'string' ? input : args?.code
    const code = typeof raw === 'string'
        ? raw.slice(0, 4096).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60/g, ' ')
        : ''
    if (/\bcua\.(?:getApp\s*\(|computer\.)/.test(code)) return 'computer'
    if (/\bcua\.(?:getTab|getBrowser|createBrowserTab)\s*\(/.test(code)) return 'browser'
    if (/\b(?:tab\.(?:playwright|cua|dom_cua)|browser\.tabs|agent\.browsers)\./.test(code)) return 'browser'
    if (!name.includes('cua_repl')) return null
    if (/\b(?:app|application|desktop)\./i.test(code)) return 'computer'
    if (/\b(?:tab|browser|page)\.|\.playwright\./i.test(code)) return 'browser'
    const title = typeof args?.title === 'string' ? args.title.slice(0, 160) : ''
    if (/浏览器|网页|标签页|\b(?:browser|chrome|safari|webpage)\b/i.test(title)) return 'browser'
    if (/桌面|电脑|访达|系统设置|\b(?:desktop|finder|computer)\b/i.test(title)) return 'computer'
    return null
}

export function classifyOperation(name: string, input: unknown): OperationKind | null {
    return remoteCommand(name, input) ? 'remote' : uiOperation(name, input)
}
