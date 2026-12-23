import { parseCliJson as parse, protectCliResult } from '@hapi/protocol/cliRedaction'
import { CliExecutionError } from './process'

export type OutputFormat = 'auto' | 'json' | 'jsonl' | 'text'

function decode(output: string, format: OutputFormat): { format: Exclude<OutputFormat, 'auto'>; data: unknown } {
    if (format === 'text') return { format, data: output }
    if (format !== 'jsonl') {
        try { return { format: 'json', data: parse(output) } }
        catch { if (format === 'json') throw new CliExecutionError('INVALID_OUTPUT') }
    }
    if (format === 'jsonl' || output.trim().includes('\n')) {
        const rows: unknown[] = []
        try {
            for (const line of output.split('\n')) if (line.trim()) rows.push(parse(line))
            return { format: 'jsonl', data: rows }
        } catch { if (format === 'jsonl') throw new CliExecutionError('INVALID_OUTPUT') }
    }
    return { format: 'text', data: output }
}

// Keep the entire result, including nested payloads and CLI-level error records.
// An invalid explicit format or oversized result fails as a whole, never as a partial success.
export function cliOutput(output: string, format: OutputFormat, secrets: string[] = []) {
    const result = decode(output, format)
    try {
        return { ...protectCliResult(result.data, secrets), format: result.format, truncated: false }
    } catch (error) {
        if (error instanceof RangeError) throw new CliExecutionError('RESULT_TOO_LARGE')
        throw error
    }
}
