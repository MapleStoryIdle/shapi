import type { z } from 'zod'
import { isObject } from '@hapi/protocol'
import { MemoryResultSchema } from '@hapi/protocol/schemas'

// A transcript is not authority. Only render the owner-scoped server record
// for approval, never a model-supplied title, text, target or revision.
type WriteResult = Exclude<z.infer<typeof MemoryResultSchema>, { items: unknown[] } | { recorded: true }>

export function memoryWriteResult(value: unknown, depth = 0): WriteResult | undefined {
    if (depth > 5) return
    if (typeof value === 'string' && value.length <= 2048) {
        try { return memoryWriteResult(JSON.parse(value), depth + 1) } catch { return }
    }
    if (Array.isArray(value)) return memoryWriteResult(value[0], depth + 1)
    if (!isObject(value)) return
    const parsed = MemoryResultSchema.safeParse(value)
    if (parsed.success) return 'items' in parsed.data || 'recorded' in parsed.data ? undefined : parsed.data
    return memoryWriteResult(value.content ?? value.result ?? value.Ok ?? value.text ?? value.output, depth + 1)
}

export function memoryReviewId(value: unknown) {
    const result = memoryWriteResult(value)
    return result && 'pending' in result ? result.reviewId : undefined
}
