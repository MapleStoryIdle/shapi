import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import {
    CustomTextApiSettingsSchema, MagpieSettingsSchema, TextApiBaseUrlSchema, type TextApiInput, type TextApiErrorCode
} from '@hapi/protocol/schemas'
import { configuration } from '@/configuration'
import { getCodexHomePath } from '@/codex/codexHome'

export class TextApiError extends Error {
    constructor(readonly code: TextApiErrorCode) {
        super(code)
    }
}

const secret = z.string().trim().min(1).max(16_384).regex(/^[\x20-\x7e]+$/)
export const localSettingsSchema = z.discriminatedUnion('provider', [
    MagpieSettingsSchema,
    CustomTextApiSettingsSchema.extend({
        apiKeyEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).refine(key => !/^(?:HAPI|SHAPI)_/i.test(key)).optional(),
        apiKeyFile: z.string().refine(isAbsolute).optional(),
        apiKey: secret.optional()
    }).refine(s => [s.apiKey, s.apiKeyFile, s.apiKeyEnv].filter(Boolean).length <= 1)
])
export type LocalSettings = z.infer<typeof localSettingsSchema>

const magpieSchema = z.object({
    base_url: TextApiBaseUrlSchema.refine(value => URL.canParse(value)
        && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(value).hostname)),
    wire_api: z.literal('responses'),
    experimental_bearer_token: secret.optional(),
    http_headers: z.object({ 'x-openai-actor-authorization': secret.optional() }).optional()
})

export type TextApiConfig = {
    provider: 'magpie' | 'openai-compatible'
    protocol: 'responses' | 'chat-completions'
    endpoint: string
    headers: Record<string, string>
    models?: Partial<Record<TextApiInput['kind'], string>>
    stream: boolean
    model: string
    effort?: string
    maxOutputTokens?: number
}

export const defaultTextApi = { provider: 'magpie', model: 'gpt-6.2-sol' } as const
export const textApiConfigPath = join(configuration.happyHomeDir, 'text-api.json')

// Re-read on every call so a config change or a Magpie credential rotation requires no restart.
export async function readTextApiSettings(signal: AbortSignal, file = textApiConfigPath): Promise<LocalSettings> {
    try {
        const raw = await readFile(file, { encoding: 'utf8', signal }).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null
            throw error
        })
        return localSettingsSchema.parse(raw === null ? defaultTextApi : JSON.parse(raw))
    } catch {
        throw new TextApiError('text_api_config')
    }
}

export async function loadTextApiProfile(signal: AbortSignal, file?: string, codexHome?: string): Promise<TextApiConfig> {
    return resolveTextApiProfile(await readTextApiSettings(signal, file), signal, codexHome)
}

export async function resolveTextApiProfile(
    settings: LocalSettings,
    signal: AbortSignal,
    codexHome = getCodexHomePath()
): Promise<TextApiConfig> {
    try {
        const read = (path: string) => readFile(path, { encoding: 'utf8', signal })
        const headers: Record<string, string> = { 'Content-Type': 'application/json' }
        let base: string
        let protocol: TextApiConfig['protocol']
        let key: string | undefined
        if (settings.provider === 'magpie') {
            const config = Bun.TOML.parse(await read(join(codexHome, 'config.toml')))
            const { magpie } = z.object({ model_providers: z.object({ magpie: magpieSchema }) }).parse(config).model_providers
            base = magpie.base_url
            protocol = 'responses'
            key = magpie.experimental_bearer_token
            const actor = magpie.http_headers?.['x-openai-actor-authorization']
            if (actor) headers['x-openai-actor-authorization'] = actor
        } else {
            base = settings.baseUrl
            protocol = settings.protocol
            key = settings.apiKey
            if (settings.apiKeyEnv) key = secret.parse(process.env[settings.apiKeyEnv])
            if (settings.apiKeyFile) key = secret.parse(await read(settings.apiKeyFile))
        }
        if (key) headers.Authorization = 'Bearer ' + key
        return {
            provider: settings.provider, protocol, headers, models: settings.models,
            endpoint: base.replace(/\/+$/, '') + (protocol === 'responses' ? '/responses' : '/chat/completions'),
            stream: settings.stream,
            model: settings.model,
            effort: settings.effort
        }
    } catch {
        throw new TextApiError('text_api_config')
    }
}

export async function loadTextApi(input: TextApiInput, signal: AbortSignal, file?: string, codexHome?: string): Promise<TextApiConfig> {
    const profile = await loadTextApiProfile(signal, file, codexHome)
    const planner = profile.provider === 'magpie' && input.kind === 'plan' ? input : null
    return {
        ...profile,
        model: (input.kind === 'daily' ? input.model : undefined) ?? profile.models?.[input.kind] ?? planner?.model ?? profile.model,
        // Do not force a reasoning parameter on custom, non-reasoning providers.
        effort: input.kind === 'predict' && (profile.provider === 'magpie' || profile.effort)
            ? 'low' : profile.effort ?? (profile.provider === 'magpie' ? planner?.effort ?? 'low' : undefined),
        maxOutputTokens: input.kind === 'predict' ? 1536 : undefined
    }
}
