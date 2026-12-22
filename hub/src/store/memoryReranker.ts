import { isAbsolute } from 'node:path'
import { memoryRules, type GrowthItem, type MemoryMetrics, type MemoryRuntime } from '@hapi/protocol/schemas'
import { localModels, rerankScores } from './memoryOnnx'

type Worker = {
    rerank(query: string, documents: string[]): Promise<unknown>
    close(): void
}

// One lazy local worker per Hub. No waiting queue, web-supplied paths, model
// downloads, IDs or remote calls. Failure leaves the original ordering intact.
export class MemoryReranker {
    private worker?: Worker
    private idle?: ReturnType<typeof setTimeout>
    private busy = false
    private until = 0

    constructor(private open: () => Worker) {}

    get status(): MemoryRuntime['reranker'] {
        return this.until > Date.now() ? 'fallback' : this.worker ? 'ready' : 'configured'
    }

    close() {
        clearTimeout(this.idle)
        this.worker?.close()
        this.worker = undefined
    }

    async order(query: string, notes: GrowthItem[], metrics: MemoryMetrics, outer?: AbortSignal) {
        if (this.busy || this.until > Date.now() || outer?.aborted || notes.length < 2) return
        const batch = notes.slice(0, memoryRules.rerankDepth)
        const start = performance.now()
        this.busy = true
        clearTimeout(this.idle)
        const timeout = AbortSignal.timeout(memoryRules.rerankTimeoutMs)
        const signal = outer ? AbortSignal.any([outer, timeout]) : timeout
        const aborted = Promise.withResolvers<never>()
        const cancel = () => aborted.reject(Error('Reranking interrupted'))
        signal.addEventListener('abort', cancel, { once: true })
        metrics.reranks++
        metrics.pairs += batch.length
        try {
            this.worker ??= this.open()
            const work = this.worker.rerank(query, batch.map(n => n.text))
            const scores = rerankScores.parse(await Promise.race([work, aborted.promise]))
            if (signal.aborted || scores.length !== batch.length) throw Error('Invalid result')
            this.idle = setTimeout(() => this.close(), 60_000)
            this.idle.unref()
            return new Map(batch.map((note, i) => [note.id, scores[i]]))
        } catch {
            metrics.rerankFailed++
            this.close()
            if (!outer?.aborted) this.until = Date.now() + 30_000
            return undefined
        } finally {
            signal.removeEventListener('abort', cancel)
            metrics.rerankMs += Math.round(performance.now() - start)
            this.busy = false
        }
    }
}

export function configuredReranker() {
    const python = process.env.SHAPI_MEMORY_BGE_PYTHON
    const dir = process.env.SHAPI_MEMORY_BGE_DIR
    if (!python || !dir || !isAbsolute(python) || !isAbsolute(dir)) return
    return new MemoryReranker(() => localModels(python, async () => { throw Error('Rerank only') }, dir))
}
