import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { rename, unlink, writeFile } from 'node:fs/promises'
import {
    TextApiSettingsRequestSchema, TextApiSettingsSchema, type TextApiSettingsRequest, type TextApiSettingsResult
} from '@hapi/protocol/schemas'
import { createTextApiKeyPair, openTextApiKey } from '@hapi/protocol/textApiKey'
import {
    localSettingsSchema, readTextApiSettings, resolveTextApiProfile, textApiConfigPath, TextApiError, type LocalSettings
} from './config'
import { requestText } from './client'

function credentials(settings: LocalSettings) {
    if (settings.provider === 'magpie') return {}
    const { apiKey, apiKeyEnv, apiKeyFile } = settings
    return { apiKey, apiKeyEnv, apiKeyFile }
}

async function saveSettings(file: string, settings: LocalSettings, signal: AbortSignal) {
    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
        await writeFile(tmp, JSON.stringify(settings, null, 4) + '\n', { mode: 0o600, flag: 'wx', signal })
        signal.throwIfAborted()
        await rename(tmp, file)
    } finally {
        await unlink(tmp).catch(() => {})
    }
}

export class TextApiSettingsService {
    private readonly salt = randomBytes(32)
    private pair?: ReturnType<typeof createTextApiKeyPair>
    private busy = false

    constructor(private readonly file = textApiConfigPath, private readonly codexHome?: string) {}

    private revision(settings: LocalSettings) {
        return createHmac('sha256', this.salt).update(JSON.stringify(settings)).digest('hex')
    }

    private view(local: LocalSettings, publicKey: string): TextApiSettingsResult {
        const { provider, model, models, effort, stream } = local
        const settings = TextApiSettingsSchema.parse({
            provider, model, models, effort, stream,
            ...(local.provider === 'magpie' ? {} : { protocol: local.protocol, baseUrl: local.baseUrl })
        })
        return {
            settings, hasKey: Object.values(credentials(local)).some(Boolean),
            revision: this.revision(local), publicKey
        }
    }

    private async candidate(
        input: Exclude<TextApiSettingsRequest, { action: 'get' }>, current: LocalSettings
    ): Promise<LocalSettings> {
        const { settings, credential } = input
        if (credential === 'none') return settings
        if (settings.provider === 'magpie') throw new TextApiError('text_api_config')
        if (credential === 'keep') {
            if (current.provider !== settings.provider || current.baseUrl !== settings.baseUrl || current.protocol !== settings.protocol) {
                throw new TextApiError('text_api_auth')
            }
            return { ...settings, ...credentials(current) }
        }
        try {
            const pair = await this.pair
            if (!pair) throw new Error()
            const apiKey = await openTextApiKey(credential, pair.privateKey, settings, input.revision)
            return localSettingsSchema.parse({ ...settings, apiKey })
        } catch {
            throw new TextApiError('text_api_auth')
        }
    }

    async handle(value: unknown): Promise<TextApiSettingsResult> {
        const parsed = TextApiSettingsRequestSchema.safeParse(value)
        if (!parsed.success) return { code: 'text_api_config' }
        const input = parsed.data
        if (input.action !== 'get') {
            if (this.busy) return { code: 'settings_busy' }
            this.busy = true
        }
        const signal = AbortSignal.timeout(input.action === 'test' ? 20_000 : 5_000)
        try {
            const current = await readTextApiSettings(signal, this.file)
            const pair = await (this.pair ??= createTextApiKeyPair())
            if (input.action === 'get') return this.view(current, pair.publicKey)
            if (input.revision !== this.revision(current)) return { code: 'settings_changed' }
            const next = await this.candidate(input, current)
            if (input.action === 'test') {
                const profile = await resolveTextApiProfile(next, signal, this.codexHome)
                const start = performance.now()
                await requestText(profile, 'Only reply OK.', 'Connection test', signal)
                return { elapsedMs: Math.round(performance.now() - start) }
            }
            try {
                await saveSettings(this.file, next, signal)
            } catch {
                return { code: 'settings_write_failed' }
            }
            return this.view(next, pair.publicKey)
        } catch (error) {
            if (signal.aborted) return { code: 'settings_timeout' }
            return { code: error instanceof TextApiError ? error.code : 'text_api_unavailable' }
        } finally {
            if (input.action !== 'get') this.busy = false
        }
    }
}
