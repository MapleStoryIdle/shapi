import { createHash } from 'node:crypto'
import { z } from 'zod'
import { MemoryEmbeddingRequestSchema, MemoryEmbeddingResultSchema, ModelMeterSchema, TextTokenUsageSchema } from '@hapi/protocol/schemas'
import type { createCredentialVault } from '../credentials'

const responseSchema = z.object({
    usage: z.object({ prompt_tokens: z.number().optional(), total_tokens: z.number().optional() }).optional().catch(undefined),
    data: z.array(z.object({ index: z.number().int().nonnegative(), embedding: z.array(z.number().finite()).min(8).max(2048) })).max(13)
})

// Operator-owned endpoint only. Neither Web, MCP nor Hub RPC can choose a
// destination, credential name or model. Never forward arbitrary auth headers.
export async function embedMemory(input: unknown, vault: Pick<ReturnType<typeof createCredentialVault>, 'useCredential'>,
    env: NodeJS.ProcessEnv = process.env) {
    try {
        const { path, texts } = MemoryEmbeddingRequestSchema.parse(input)
        if (env.SHAPI_MEMORY_LOCAL_GGUF || env.SHAPI_MEMORY_LOCAL_PYTHON) {
            // Fail closed on a partial or conflicting configuration.
            if (env.SHAPI_MEMORY_EMBED_URL || env.SHAPI_MEMORY_EMBED_ALIAS) return null
            const { localEmbedding } = await import('./localEmbedding')
            return localEmbedding(texts, env)
        }
        const model = env.SHAPI_MEMORY_EMBED_MODEL?.trim()
        if (!model || !env.SHAPI_MEMORY_EMBED_URL) return null
        const url = new URL(env.SHAPI_MEMORY_EMBED_URL)
        const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
        if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) return null
        async function request(token?: string) {
            const response = await fetch(url, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(1350),
                headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
                body: JSON.stringify({ model, input: texts, encoding_format: 'float' })
            })
            if (!response.ok || !response.body) throw Error('Embedding unavailable')
            const reader = response.body.getReader()
            const chunks: Uint8Array[] = []
            let size = 0
            while (true) {
                const { value, done } = await reader.read()
                if (done) break
                if ((size += value.byteLength) > 1024 * 1024) {
                    await reader.cancel()
                    throw Error('Oversize embedding')
                }
                chunks.push(value)
            }
            const { data, usage } = responseSchema.parse(JSON.parse(Buffer.concat(chunks).toString()))
            data.sort((a, b) => a.index - b.index)
            if (data.length !== texts.length || data.some((row, i) => row.index !== i || row.embedding.length !== data[0].embedding.length)) return null
            return MemoryEmbeddingResultSchema.parse({
                provider: 'compatible',
                model: createHash('sha256').update(JSON.stringify([url.href, model, data[0].embedding.length])).digest('hex'),
                meter: ModelMeterSchema.safeParse({ model, effort: 'none' }).data,
                usage: TextTokenUsageSchema.safeParse({
                    total: usage?.total_tokens ?? usage?.prompt_tokens, input: usage?.prompt_tokens ?? usage?.total_tokens, output: 0
                }).data,
                vectors: data.map(d => d.embedding)
            })
        }
        const alias = env.SHAPI_MEMORY_EMBED_ALIAS
        if (!alias) return local ? await request() : null
        return await vault.useCredential(path, 'memory-embedding', { alias, allowProduction: false },
            async credential => credential.kind === 'token' ? request(credential.token) : null)
    } catch { return null }
}
