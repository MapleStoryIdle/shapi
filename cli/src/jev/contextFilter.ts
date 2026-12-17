import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { configuration } from '@/configuration'
import type { JevContextFilterPreset, JevContextFilterSettings } from '@hapi/protocol/schemas'
import { evaluateJevOutputChunks } from './client'

const CONTEXT_ID = /^ctx_[0-9a-f]{32}$/
const MAX_EVALUATED_CHUNKS = 12
const MAX_EVALUATION_CHARS_PER_CHUNK = 8_000
const MAX_RETAINED_CHARS = 12_000
const MAX_RECALL_CHARS = 120_000
const MAX_RECALL_LINES = 2_000

type FilterPolicy = {
    minimumChars: number
    chunkChars: number
    retainThreshold: number
}

const POLICIES: Record<JevContextFilterPreset, FilterPolicy> = {
    shadow: { minimumChars: 8_000, chunkChars: 4_000, retainThreshold: 0.5 },
    conservative: { minimumChars: 24_000, chunkChars: 6_000, retainThreshold: 0.45 },
    balanced: { minimumChars: 8_000, chunkChars: 4_000, retainThreshold: 0.55 }
}

export type JevContextFilterRuntime = {
    settings: JevContextFilterSettings
    cacheDirectory: string
}

type OutputChunk = {
    text: string
    startLine: number
    endLine: number
}

type CachedOutput = {
    version: 1
    createdAt: number
    command: string
    output: string
}

export type JevFilterEvaluator = (input: { command: string; chunks: string[] }) => Promise<number[] | null>

export function createJevContextFilterCacheDirectory(sessionId: string): string {
    const safeSessionId = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 160) || 'session'
    return join(configuration.happyHomeDir, 'jev-context-filter', safeSessionId)
}

export function parseJevContextFilterHookOptions(args: string[]): JevContextFilterRuntime | null {
    if (!args.includes('--jev-context-filter')) return null
    const cacheIndex = args.indexOf('--cache-dir')
    const presetIndex = args.indexOf('--preset')
    const cacheDirectory = cacheIndex >= 0 ? args[cacheIndex + 1] : undefined
    const preset = presetIndex >= 0 ? args[presetIndex + 1] : undefined
    if (!cacheDirectory || !isAbsolute(cacheDirectory)) return null
    if (preset !== 'shadow' && preset !== 'conservative' && preset !== 'balanced') return null
    return {
        settings: { enabled: true, preset },
        cacheDirectory: resolve(cacheDirectory)
    }
}

function readHookResponse(value: unknown): { output: string; command: string; successful: boolean } | null {
    if (!value || typeof value !== 'object') return null
    const input = value as Record<string, unknown>
    if (input.tool_name !== 'Bash') return null

    const response = input.tool_response
    const responseRecord = response && typeof response === 'object' && !Array.isArray(response)
        ? response as Record<string, unknown>
        : null
    if (responseRecord) {
        const exitCode = responseRecord.exit_code ?? responseRecord.exitCode
        if ((typeof exitCode === 'number' && exitCode !== 0)
            || responseRecord.success === false
            || responseRecord.is_error === true
            || responseRecord.status === 'error') return null
        if (typeof responseRecord.stderr === 'string' && responseRecord.stderr.trim()) return null
        if (typeof responseRecord.error === 'string' && responseRecord.error.trim()) return null
    }

    // Some Codex versions flatten a Bash result into text. Be deliberately
    // conservative: a result that even resembles a command failure remains
    // untouched rather than risking an omitted diagnostic.
    if (typeof response === 'string'
        && /(?:^|\n)\s*(?:exit code\s*[:=]\s*[1-9]|command failed|error:|stderr:)/im.test(response)) return null

    const output = typeof response === 'string'
        ? response
        : responseRecord && typeof responseRecord.stdout === 'string'
            ? responseRecord.stdout
            : responseRecord && typeof responseRecord.output === 'string'
                ? responseRecord.output
                : responseRecord && typeof responseRecord.content === 'string'
                    ? responseRecord.content
                    : typeof response === 'object' && response !== null
                        ? JSON.stringify(response)
                        : null
    if (!output) return null

    const toolInput = input.tool_input
    const command = toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)
        ? String((toolInput as Record<string, unknown>).command ?? (toolInput as Record<string, unknown>).cmd ?? 'Bash command')
        : 'Bash command'
    return { output, command, successful: true }
}

/** Remove common secrets before an output chunk is sent to TypeSafe. */
export function redactJevInput(value: string): string {
    return value
        .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
        .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]{12,}/gi, '$1[REDACTED]')
        .replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED API KEY]')
        .replace(/\b(AKIA[0-9A-Z]{16})\b/g, '[REDACTED AWS KEY]')
        .replace(/\b(api[_-]?key|token|secret|password)\s*([:=])\s*([^\s'"`]+)/gi, '$1$2[REDACTED]')
}

function boundedJevChunk(value: string): string {
    const redacted = redactJevInput(value)
    if (redacted.length <= MAX_EVALUATION_CHARS_PER_CHUNK) return redacted
    const half = Math.floor(MAX_EVALUATION_CHARS_PER_CHUNK / 2)
    return `${redacted.slice(0, half)}\n[... HAPI omitted middle of this evaluation chunk ...]\n${redacted.slice(-half)}`
}

/** Local hard guard: semantic classifiers may be wrong; diagnostics stay visible. */
function hasDiagnosticSignal(value: string): boolean {
    return /(?:\b(?:error|exception|fatal|failed|failure|warning|warn)\b|\bFAIL(?:ED)?\b|exit code\s*[:=]\s*[1-9])/i.test(value)
}

function splitOutput(text: string, maxChars: number): OutputChunk[] {
    const lines = text.split('\n')
    const chunks: OutputChunk[] = []
    let startLine = 1
    let current: string[] = []
    let currentChars = 0
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]
        const nextChars = line.length + 1
        if (current.length > 0 && currentChars + nextChars > maxChars) {
            chunks.push({ text: current.join('\n'), startLine, endLine: index })
            current = []
            currentChars = 0
            startLine = index + 1
        }
        current.push(line)
        currentChars += nextChars
    }
    if (current.length > 0) chunks.push({ text: current.join('\n'), startLine, endLine: lines.length })
    return chunks
}

async function writeCachedOutput(cacheDirectory: string, command: string, output: string): Promise<string> {
    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 })
    await chmod(cacheDirectory, 0o700).catch(() => {})
    const id = `ctx_${randomUUID().replace(/-/g, '')}`
    const target = join(cacheDirectory, `${id}.json`)
    const temporary = join(cacheDirectory, `.${id}.${randomUUID()}.tmp`)
    const record: CachedOutput = { version: 1, createdAt: Date.now(), command, output }
    await writeFile(temporary, JSON.stringify(record), { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, target)
    await chmod(target, 0o600).catch(() => {})
    return id
}

function hookReplacement(input: {
    id: string
    totalLines: number
    omitted: Array<{ startLine: number; endLine: number }>
    retained: OutputChunk[]
}): string {
    const omittedRanges = input.omitted.map((chunk) => `${chunk.startLine}-${chunk.endLine}`).join(', ')
    const retained = input.retained.length === 0
        ? '(No high-value chunks retained inline.)'
        : input.retained.map((chunk) => `[lines ${chunk.startLine}-${chunk.endLine}]\n${chunk.text}`).join('\n\n')
    return [
        '[HAPI Context Filter]',
        `A large successful Bash result was locally cached as ${input.id}.`,
        `Omitted low-value lines: ${omittedRanges || 'none'} of ${input.totalLines}.`,
        'Use functions.hapi__recall_context with this id and a bounded line range if exact raw output is needed.',
        '',
        retained
    ].join('\n')
}

export async function filterJevContextHookInput(
    hookInput: unknown,
    runtime: JevContextFilterRuntime,
    evaluate: JevFilterEvaluator = evaluateJevOutputChunks
): Promise<{ continue: false; stopReason: string; reason: string } | null> {
    if (!runtime.settings.enabled) return null
    const parsed = readHookResponse(hookInput)
    if (!parsed?.successful) return null
    const policy = POLICIES[runtime.settings.preset]
    if (parsed.output.length < policy.minimumChars) return null

    // Bound one hook invocation's Jev fan-out while still handling arbitrarily
    // large outputs. Line boundaries are retained for precise recall.
    const lineCount = parsed.output.split('\n').length
    const chunks = splitOutput(
        parsed.output,
        Math.max(policy.chunkChars, Math.ceil((parsed.output.length + lineCount) / MAX_EVALUATED_CHUNKS))
    )
    if (chunks.length === 0 || chunks.length > MAX_EVALUATED_CHUNKS) return null
    const probabilities = await evaluate({
        command: redactJevInput(parsed.command),
        chunks: chunks.map((chunk) => boundedJevChunk(chunk.text))
    })
    if (!probabilities || probabilities.length !== chunks.length) return null
    // Shadow mode makes every decision observable to the local evaluator but
    // intentionally leaves Codex's original tool result untouched.
    if (runtime.settings.preset === 'shadow') return null

    const retained = chunks.filter((chunk, index) => hasDiagnosticSignal(chunk.text) || probabilities[index] >= policy.retainThreshold)
    const omitted = chunks.filter((chunk, index) => !hasDiagnosticSignal(chunk.text) && probabilities[index] < policy.retainThreshold)
    if (omitted.length === 0) return null

    const diagnosticChunks = retained.filter((chunk) => hasDiagnosticSignal(chunk.text))
    const diagnosticChars = diagnosticChunks.reduce((total, chunk) => total + chunk.text.length, 0)
    // Never make an inline diagnostic disappear merely to save context. A
    // massive diagnostic result is safer to pass through unchanged.
    if (diagnosticChars > MAX_RETAINED_CHARS) return null
    let optionalChars = 0
    const optionalBudget = MAX_RETAINED_CHARS - diagnosticChars
    const visible = retained.filter((chunk) => {
        if (hasDiagnosticSignal(chunk.text)) return true
        if (optionalChars + chunk.text.length > optionalBudget) return false
        optionalChars += chunk.text.length
        return true
    })
    const id = await writeCachedOutput(runtime.cacheDirectory, parsed.command, parsed.output)
    const reason = hookReplacement({
        id,
        totalLines: lineCount,
        omitted: omitted.map(({ startLine, endLine }) => ({ startLine, endLine })),
        retained: visible
    })
    // Do not replace the result unless it actually saves a useful amount of
    // context. This avoids turning a small/high-value result into boilerplate.
    if (parsed.output.length - reason.length < 2_000) {
        await rm(join(runtime.cacheDirectory, `${id}.json`), { force: true }).catch(() => {})
        return null
    }
    return {
        continue: false,
        stopReason: 'HAPI context filter replaced a large successful Bash result.',
        reason
    }
}

async function readStdin(): Promise<string> {
    const parts: Uint8Array[] = []
    for await (const part of process.stdin) {
        parts.push(typeof part === 'string' ? Buffer.from(part) : part)
    }
    return Buffer.concat(parts).toString('utf8')
}

/** Codex command-hook entrypoint. It must fail open and never log to stdout. */
export async function runJevContextFilterHookForwarder(args: string[]): Promise<void> {
    try {
        const runtime = parseJevContextFilterHookOptions(args)
        if (!runtime) return
        const raw = await readStdin()
        if (!raw.trim()) return
        const replacement = await filterJevContextHookInput(JSON.parse(raw), runtime)
        if (replacement) process.stdout.write(JSON.stringify(replacement))
    } catch {
        // The original tool result remains visible when this hook fails.
    }
}

export async function recallJevContext(input: {
    cacheDirectory: string
    id: string
    startLine?: number
    endLine?: number
}): Promise<string> {
    if (!CONTEXT_ID.test(input.id)) throw new Error('Invalid context cache id')
    const cacheDirectory = resolve(input.cacheDirectory)
    const target = resolve(cacheDirectory, `${input.id}.json`)
    if (dirname(target) !== cacheDirectory) throw new Error('Invalid context cache path')
    const record = JSON.parse(await readFile(target, 'utf8')) as CachedOutput
    if (record.version !== 1 || typeof record.output !== 'string') throw new Error('Invalid context cache')

    const lines = record.output.split('\n')
    const requestedStart = input.startLine ?? 1
    const requestedEnd = input.endLine ?? Math.min(lines.length, requestedStart + MAX_RECALL_LINES - 1)
    if (!Number.isInteger(requestedStart) || !Number.isInteger(requestedEnd) || requestedStart < 1 || requestedEnd < requestedStart) {
        throw new Error('Invalid line range')
    }
    const start = Math.min(requestedStart, lines.length)
    const end = Math.min(requestedEnd, Math.min(lines.length, start + MAX_RECALL_LINES - 1))
    let text = lines.slice(start - 1, end).map((line, index) => `${start + index}: ${line}`).join('\n')
    if (text.length > MAX_RECALL_CHARS) {
        text = `${text.slice(0, MAX_RECALL_CHARS)}\n[Recall truncated at ${MAX_RECALL_CHARS} characters.]`
    }
    return `Cached Bash output ${input.id}; command: ${record.command}\nlines ${start}-${end} of ${lines.length}:\n${text}`
}

export async function cleanupJevContextFilterCache(cacheDirectory: string): Promise<void> {
    await rm(cacheDirectory, { recursive: true, force: true }).catch(() => {})
    // Remove a now-empty per-feature parent when possible without touching any
    // cache owned by another active session.
    await readdir(dirname(cacheDirectory)).then(async (entries) => {
        if (entries.length === 0) await rm(dirname(cacheDirectory), { recursive: false, force: true })
    }).catch(() => {})
}
