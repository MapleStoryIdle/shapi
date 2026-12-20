// Run the offline scorer on an authorised, redacted Coding Agent history.
// This entrypoint deliberately rejects synthetic fixtures: they belong in unit
// tests and must never be reported as historical product evidence.
import { replayHistory, validateHistory, type ReplayModels } from '../src/store/memoryReplay'
import { localModels } from './replayMemoryHistoryModels'

type CheckedHistory = ReturnType<typeof validateHistory>

function ensure(ok: unknown, message: string): asserts ok {
    if (!ok) throw Error(message)
}

/** Validate the minimum sample size for a real holdout before starting models. */
export function validateRealHistory(raw: unknown): CheckedHistory {
    const checked = validateHistory(raw)
    const { data, test } = checked
    ensure(data.source !== 'synthetic', 'Synthetic histories are not accepted')
    const positives = test.filter(turn => turn.gold.length > 0).length
    const negatives = test.length - positives
    const automatic = test.filter(turn => turn.mode === 'auto').length
    const mcp = test.filter(turn => turn.mode === 'mcp').length
    ensure(test.length >= 200, 'At least 200 holdout turns are required')
    ensure(positives >= 80, 'At least 80 positive holdout turns are required')
    ensure(negatives >= 40, 'At least 40 negative holdout turns are required')
    ensure(automatic >= 80, 'At least 80 automatic holdout turns are required')
    ensure(mcp > 0, 'At least one MCP holdout turn is required')
    return checked
}

/**
 * A deliberately weaker gate for the local proxy run.  It is useful for
 * replaying observed injection labels, but must never be reported as a real
 * memory-quality benchmark.
 */
export function validateProxyHistory(raw: unknown): CheckedHistory {
    const checked = validateHistory(raw)
    const { data, test } = checked
    ensure(data.source === 'prior-requests', 'Proxy histories must use prior-requests source')
    ensure(test.length >= 200, 'At least 200 proxy holdout turns are required')
    ensure(test.some(turn => turn.gold.length) && test.some(turn => !turn.gold.length),
        'Proxy history needs both observed-positive and negative turns')
    ensure(test.some(turn => turn.mode === 'auto') && test.some(turn => turn.mode === 'mcp'),
        'Proxy history needs both auto and MCP turns')
    return checked
}

async function run(raw: unknown, models: ReplayModels | undefined, proxy: boolean) {
    proxy ? validateProxyHistory(raw) : validateRealHistory(raw)
    return replayHistory(raw, models)
}

if (import.meta.main) {
    let models: ReturnType<typeof localModels> | undefined
    try {
        const args = process.argv.slice(2)
        const proxy = args[0] === '--proxy'
        if (proxy) args.shift()
        const [path, python, encoder, reranker] = args
        ensure(path, 'Missing history file')
        const file = Bun.file(path)
        ensure(file.size > 0 && file.size <= 8 * 1024 * 1024, 'Invalid history file')
        const raw: unknown = await file.json()
        const checked = proxy ? validateProxyHistory(raw) : validateRealHistory(raw)
        if (python || encoder || reranker) {
            ensure(!!python && !!encoder && !!reranker, 'All model arguments are required')
            models = localModels(python, encoder, reranker)
            await models.warmup()
        } else {
            ensure(checked.data.backend === 'local', 'Semantic and adaptive histories require local model arguments')
        }
        const report = await run(raw, models, proxy)
        console.log(JSON.stringify(proxy ? { labelMode: 'observed-injection-proxy', ...report } : report))
    } catch {
        // Never echo a path, query, note text, model error or parser details.
        console.error('Benchmark stopped. Provide an authorised redacted history and valid local model setup.')
        process.exitCode = 1
    } finally {
        models?.close()
    }
}
