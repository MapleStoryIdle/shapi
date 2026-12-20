// The optional ONNX worker is CLI-only. The Hub cannot launch it or accept paths.
import { replayHistory, validateHistory } from '../src/store/memoryReplay'
import { localModels } from './replayMemoryHistoryModels'
export { replayHistory, validateHistory }

function ensure(ok: unknown, message: string): asserts ok {
    if (!ok) throw Error(message)
}

if (import.meta.main) {
    try {
        const [, , path, python, encoder, reranker] = process.argv
        ensure(path && python && encoder && reranker, 'Missing arguments')
        const file = Bun.file(path)
        ensure(file.size > 0 && file.size <= 8 * 1024 * 1024, 'Invalid file')
        const raw: unknown = await file.json()
        validateHistory(raw)
        const models = localModels(python, encoder, reranker)
        try {
            await models.warmup()
            console.log(JSON.stringify(await replayHistory(raw, models)))
        } finally { models.close() }
    } catch {
        // Zod, model and filesystem errors can include private input.
        console.error('Replay stopped. Check the redacted file, split, model formats and local worker.')
        process.exitCode = 1
    }
}
