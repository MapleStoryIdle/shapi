import { z } from 'zod'
import { TextTokenUsageSchema, type TextTokenUsage } from '@hapi/protocol/schemas'
import { TextApiError, type TextApiConfig } from './config'

const MAX_BYTES = 2 * 1024 * 1024
const MAX_CHARS = 16_000
const cacheUsage = z.object({
    cached_tokens: z.number().int().nonnegative().optional(),
    cache_write_tokens: z.number().int().nonnegative().optional(),
    cache_write_tokens_details: z.object({ ttl_12h_tokens: z.number().int().nonnegative().optional() }).optional()
}).optional().catch(undefined)
const providerUsage = z.object({
    prompt_cache_hit_tokens: z.number().int().nonnegative().optional().catch(undefined),
    input_tokens_details: cacheUsage, prompt_tokens_details: cacheUsage,
    input_tokens: z.number().optional(), output_tokens: z.number().optional(),
    prompt_tokens: z.number().optional(), completion_tokens: z.number().optional(),
    total_tokens: z.number().optional()
})

function tokens(raw: unknown): TextTokenUsage | undefined {
    const data = providerUsage.safeParse(raw).data
    if (!data) return
    const input = data.input_tokens ?? data.prompt_tokens
    const output = data.output_tokens ?? data.completion_tokens
    const total = data.total_tokens ?? (input !== undefined && output !== undefined ? input + output : undefined)
    const detail = data.input_tokens_details ?? data.prompt_tokens_details
    return TextTokenUsageSchema.safeParse({ total, input, output, cached: detail?.cached_tokens ?? data.prompt_cache_hit_tokens,
        cacheWrite: detail?.cache_write_tokens, cacheWrite12h: detail?.cache_write_tokens_details?.ttl_12h_tokens }).data
}

type OnUsage = (usage: TextTokenUsage) => void
const response = z.object({
    usage: z.unknown().optional(),
    status: z.string().optional(),
    error: z.unknown().optional(),
    output: z.array(z.object({
        type: z.string(),
        content: z.array(z.object({ type: z.string(), text: z.string().optional() })).optional()
    })).optional()
})
const chatMessage = z.object({ content: z.string().nullish(), tool_calls: z.unknown().optional(), function_call: z.unknown().optional() })
const packet = z.object({
    usage: z.unknown().optional(),
    type: z.string().optional(),
    error: z.unknown().optional(),
    delta: z.unknown().optional(),
    response: response.optional(),
    choices: z.array(z.object({
        delta: chatMessage.optional(),
        message: chatMessage.optional(),
        finish_reason: z.string().nullish()
    })).optional()
})

function invalid(): never {
    throw new TextApiError('text_api_response')
}

function responseText(data: z.infer<typeof response>): string {
    if (data.error || (data.status && data.status !== 'completed')) invalid()
    return (data.output ?? []).map(item => {
        if (item.type === 'reasoning') return ''
        if (item.type !== 'message') invalid()
        return (item.content ?? []).map(part => part.type === 'output_text' ? part.text ?? '' : invalid()).join('')
    }).join('\n')
}

async function readText(body: ReadableStream<Uint8Array>, config: TextApiConfig, streaming: boolean, signal: AbortSignal, onPreview?: (text: string) => void, onUsage?: OnUsage): Promise<string> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let total = 0
    let pending = ''
    let text = ''
    let completed = false
    let awaitingUsage = false
    let lastPreview = -Infinity
    function accept(raw: string) {
        if (raw === '[DONE]') {
            if (config.protocol === 'chat-completions') {
                completed = true
                awaitingUsage = false
            }
            return
        }
        const json: unknown = JSON.parse(raw)
        const part = packet.parse(json)
        const usage = onUsage && tokens(part.response?.usage ?? part.usage)
        if (usage) {
            onUsage?.(usage)
            awaitingUsage = false
        }
        if (part.error || part.type === 'error') invalid()
        if (config.protocol === 'responses') {
            if (!streaming) {
                text = responseText(response.parse(json))
                completed = true
            } else if (part.type === 'response.output_text.delta' && typeof part.delta === 'string') {
                text += part.delta
            } else if (part.type === 'response.completed' && part.response) {
                text = responseText(part.response) || text
                completed = true
            } else if (part.type === 'response.failed' || part.type === 'response.incomplete') {
                invalid()
            }
        } else {
            const choice = part.choices?.[0]
            const message = choice?.delta ?? choice?.message
            if (message?.tool_calls || message?.function_call || (choice?.finish_reason && choice.finish_reason !== 'stop')) invalid()
            text += message?.content ?? ''
            if (choice?.finish_reason === 'stop' || !streaming) {
                completed = true
                // Streaming chat usage can arrive in a separate, choices: [] frame.
                awaitingUsage = streaming && !!onUsage && !usage
            }
        }
        if (text.length > MAX_CHARS) invalid()
        if (!completed && text && onPreview && performance.now() - lastPreview > 120) {
            lastPreview = performance.now()
            onPreview(text.length <= 200 ? text : '…' + text.slice(-199))
        }
    }
    function acceptEvent(event: string) {
        const raw = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart()).join('\n').trim()
        if (raw) accept(raw)
    }
    try {
        while (!completed || awaitingUsage) {
            signal.throwIfAborted()
            const { done, value } = await reader.read()
            if (done) {
                pending += decoder.decode()
                if (streaming) acceptEvent(pending)
                else accept(pending)
                break
            }
            total += value.byteLength
            if (total > MAX_BYTES) invalid()
            pending += decoder.decode(value, { stream: true })
            if (!streaming) continue
            const frames = pending.split(/\r?\n\r?\n/)
            pending = frames.pop() ?? ''
            for (const frame of frames) {
                acceptEvent(frame)
                if (completed && !awaitingUsage) break
            }
        }
        if (!completed || !text.trim()) invalid()
        return text.trim()
    } finally {
        void reader.cancel().catch(() => {})
    }
}

export async function requestText(config: TextApiConfig, instructions: string, input: string, signal: AbortSignal, onPreview?: (text: string) => void, onUsage?: OnUsage): Promise<string> {
    const { model, effort, stream, protocol } = config
    const payload = protocol === 'responses' ? {
        model, stream, store: false, instructions,
        max_output_tokens: config.maxOutputTokens,
        input: [{ role: 'user', content: [{ type: 'input_text', text: input }] }],
        ...(effort ? { reasoning: { effort } } : {})
    } : {
        max_completion_tokens: config.maxOutputTokens,
        model, stream, messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }],
        ...(stream && onUsage ? { stream_options: { include_usage: true } } : {}),
        ...(effort ? { reasoning_effort: effort } : {})
    }
    const result = await fetch(config.endpoint, {
        method: 'POST', redirect: 'error', signal,
        headers: { ...config.headers, Accept: stream ? 'text/event-stream' : 'application/json' },
        body: JSON.stringify(payload)
    })
    if (!result.ok || !result.body) {
        void result.body?.cancel().catch(() => {})
        if (result.status === 401 || result.status === 403) throw new TextApiError('text_api_auth')
        if (result.status === 429) throw new TextApiError('text_api_rate_limit')
        throw new TextApiError('text_api_unavailable')
    }
    const type = result.headers.get('content-type') ?? ''
    try {
        return await readText(result.body, config, type.includes('text/event-stream') || (!type && stream), signal, onPreview, onUsage)
    } catch {
        throw new TextApiError('text_api_response')
    }
}
