import { choice, noul, TypeSafeClient } from '@typesafe-ai/sdk'

const REQUEST_TIMEOUT_MS = 1_500

function apiKey(): string | null {
    const value = process.env.TYPESAFE_API_KEY?.trim()
    return value || null
}

function createClient(key: string): TypeSafeClient {
    return new TypeSafeClient({
        apiKey: key,
        logLevel: 'off',
        timeout: REQUEST_TIMEOUT_MS,
        retry: {
            maxRetries: 0,
            apiConnectionError: false,
            apiTimeoutError: false
        }
    })
}

/** Whether this Runner can make local Jev calls without involving the Hub/Web. */
export function hasJevApiKey(): boolean {
    return apiKey() !== null
}

/**
 * Returns a relevance probability for every output chunk, or null when Jev is
 * unavailable. Callers intentionally fail open so a transient network/API
 * failure can never hide a terminal result from Codex.
 */
export async function evaluateJevOutputChunks(input: {
    command: string
    chunks: string[]
}): Promise<number[] | null> {
    const key = apiKey()
    if (!key || input.chunks.length === 0) return null

    try {
        const questions = Object.fromEntries(input.chunks.map((_, index) => [
            `chunk_${index}`,
            noul(
                'Does this terminal-output chunk contain information that a coding agent should retain? ' +
                'Retain errors, warnings, failing tests, changed files, actionable diagnostics, and requested data. ' +
                'Discard routine progress, repeated listings, dependency noise, and redundant successful output.'
            )
        ]))
        const result = await createClient(key).systemOne({
            state: {
                command: input.command,
                chunks: input.chunks
            },
            questions
        }, {
            timeout: REQUEST_TIMEOUT_MS,
            retry: { maxRetries: 0, apiConnectionError: false, apiTimeoutError: false }
        })
        const values = input.chunks.map((_, index) => result.answers[`chunk_${index}`]?.noul)
        return values.every((value): value is number => typeof value === 'number' && Number.isFinite(value))
            ? values
            : null
    } catch {
        return null
    }
}

export type JevChoiceResult = {
    choice: string
    confidence: number
    probabilities: Record<string, number>
}

/** A small, deterministic Jev decision primitive exposed through the local MCP. */
export async function chooseWithJev(input: {
    question: string
    options: Array<{ id: string; description: string }>
}): Promise<JevChoiceResult | null> {
    const key = apiKey()
    if (!key || input.options.length < 2) return null

    try {
        const criteria = Object.fromEntries(input.options.map((option) => [option.id, option.description]))
        const result = await createClient(key).systemOne({
            state: { question: input.question },
            questions: {
                selection: choice('Choose the single option that best answers the question.', criteria)
            }
        }, {
            timeout: REQUEST_TIMEOUT_MS,
            retry: { maxRetries: 0, apiConnectionError: false, apiTimeoutError: false }
        })
        const answer = result.answers.selection
        const probabilities = Object.fromEntries(Object.entries(answer.probabilities)
            .filter((entry): boolean => typeof entry[1] === 'number' && Number.isFinite(entry[1])))
        if (typeof answer.choice !== 'string' || typeof answer.confidence !== 'number') return null
        return { choice: answer.choice, confidence: answer.confidence, probabilities }
    } catch {
        return null
    }
}
