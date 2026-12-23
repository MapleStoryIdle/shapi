import { closeSync, openSync, readSync } from 'node:fs';
import { z } from 'zod';
import { findLocalCodexSession } from '@hapi/protocol/codexTranscript';

const SessionMetaSchema = z.object({
    type: z.literal('session_meta'),
    payload: z.object({
        id: z.string(),
        model_provider: z.string().trim().min(1)
    })
});

/** Read only the saved thread header; never load its conversation history. */
export function readCodexSessionModelProvider(threadId: string): string | undefined {
    const session = findLocalCodexSession(threadId);
    if (!session) return undefined;

    const descriptor = openSync(session.file, 'r');
    try {
        const chunks: Buffer[] = [];
        while (true) {
            const buffer = Buffer.alloc(4096);
            const length = readSync(descriptor, buffer, 0, buffer.length, null);
            if (length === 0) break;
            const chunk = buffer.subarray(0, length);
            const newline = chunk.indexOf(10);
            chunks.push(newline < 0 ? chunk : chunk.subarray(0, newline));
            if (newline >= 0) break;
        }
        const parsed = SessionMetaSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        if (!parsed.success || parsed.data.payload.id !== threadId) {
            throw new Error(`Cannot determine the saved model provider for Codex thread ${threadId}`);
        }
        return parsed.data.payload.model_provider;
    } finally {
        closeSync(descriptor);
    }
}
