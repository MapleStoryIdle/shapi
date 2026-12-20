import { writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { defaultTextApi, loadTextApiProfile, textApiConfigPath } from '@/textApi/config'
import { TextApiService } from '@/textApi/service'
import type { CommandDefinition } from './types'

const usage = `shapi text-api [status|init|test]

  status   Show the effective provider, protocol and model names (no secrets)
  init     Create a local Magpie configuration without overwriting a file
  test     Send one short, billable test request (no session)

Config: ${textApiConfigPath}
For a custom provider, replace the JSON with:
{
    "provider": "openai-compatible",
    "protocol": "chat-completions",
    "baseUrl": "https://example.com/v1",
    "apiKeyEnv": "MY_TEXT_API_KEY",
    "model": "my-model",
    "stream": true
}
Protocol: responses or chat-completions. See docs/text-api.md.`

export const textApiCommand: CommandDefinition = {
    name: 'text-api',
    requiresRuntimeAssets: false,
    run: async ({ commandArgs }) => {
        const action = commandArgs[0] ?? 'status'
        try {
            if (action === 'init') {
                await writeFile(textApiConfigPath, JSON.stringify(defaultTextApi, null, 4) + '\n', { flag: 'wx', mode: 0o600 })
                console.log(textApiConfigPath)
            } else if (action === 'test') {
                const start = Date.now()
                const result = await new TextApiService().generate({
                    requestId: randomUUID(), input: { kind: 'optimize', mode: 'concise', text: 'Please help me check this change.' }
                })
                if ('code' in result) {
                    console.error(result.code)
                    process.exitCode = 1
                } else {
                    console.log(`OK (${Date.now() - start} ms)`)
                }
            } else if (action === 'status') {
                console.log('Config:', textApiConfigPath)
                const signal = AbortSignal.timeout(3000)
                const config = await loadTextApiProfile(signal)
                console.log(config.provider, config.protocol, new URL(config.endpoint).origin, config.stream ? 'stream' : 'json')
                for (const kind of ['optimize', 'daily', 'summary', 'handoff', 'plan'] as const) {
                    const fallback = config.provider === 'magpie' && kind === 'plan' ? 'planner selection' : config.model
                    console.log(kind + ':', config.models?.[kind] ?? fallback)
                }
            } else {
                console.log(usage)
                if (action !== '-h' && action !== '--help') process.exitCode = 1
            }
        } catch (error) {
            console.error((error as NodeJS.ErrnoException).code === 'EEXIST'
                ? 'File already exists: ' + textApiConfigPath
                : 'Check your text API configuration and credentials: ' + textApiConfigPath)
            process.exitCode = 1
        }
    }
}
