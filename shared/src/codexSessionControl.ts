import { z } from 'zod'

/** Per-native-thread preferences for future SHAPI sends, never global Codex settings. */
export const NativeCodexSessionConfigurationSchema = z.object({
    model: z.string().trim().min(1).max(200).nullable().optional(),
    modelReasoningEffort: z.string().trim().min(1).max(40).nullable().optional(),
    serviceTier: z.enum(['standard', 'fast']).nullable().optional()
}).strict()

export type NativeCodexSessionConfiguration = z.infer<typeof NativeCodexSessionConfigurationSchema>

export const NativeCodexUserInputSchema = z.object({
    threadId: z.string().min(1).max(512),
    turnId: z.string().min(1).max(512),
    itemId: z.string().min(1).max(512),
    /** Older app-servers omitted this field for blocking requests. */
    isBlocking: z.boolean().optional(),
    questions: z.array(z.object({
        id: z.string().min(1).max(512),
        question: z.string().min(1).max(8_000),
        options: z.array(z.object({
            label: z.string().min(1).max(2_000),
            description: z.string().max(4_000).nullable().optional()
        })).max(20).nullable().optional()
    })).min(1).max(10)
})
export type NativeCodexUserInput = z.infer<typeof NativeCodexUserInputSchema>

export const NativeCodexSessionControlActionSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('answerUserInput'),
        expectedTurnId: z.string().min(1).max(512),
        requestId: z.string().min(1).max(512),
        answers: z.record(z.string(), z.object({ answers: z.array(z.string().max(8_000)).min(1).max(20) }))
    }).strict(),
    z.object({ action: z.literal('stop'), expectedTurnId: z.string().trim().min(1).max(512) }).strict(),
    z.object({ action: z.literal('configure'), configuration: NativeCodexSessionConfigurationSchema }).strict(),
    z.object({ action: z.literal('resumeQueue') }).strict()
])

export type NativeCodexSessionControlAction = z.infer<typeof NativeCodexSessionControlActionSchema>

export const NativeCodexSessionControlsSchema = z.object({
    canStop: z.boolean(),
    canSteer: z.literal(true).optional(),
    canConfigure: z.boolean(),
    configuration: NativeCodexSessionConfigurationSchema,
    queuePaused: z.boolean(),
    /** Cancellation was requested, not yet confirmed by the owning Codex turn. */
    stoppingTurnId: z.string().min(1).max(512).optional(),
    unavailableReason: z.enum(['external_control_unavailable', 'shared_configuration_unsupported', 'unsupported']).optional()
}).strict()
export type NativeCodexSessionControls = z.infer<typeof NativeCodexSessionControlsSchema>

export type NativeCodexSessionControlResponse = {
    success: true
    controls: NativeCodexSessionControls
} | {
    success: false
    code: 'session_not_found' | 'not_native_session' | 'invalid_request' | 'unsupported' | 'turn_changed' | 'control_busy' | 'control_unconfirmed' | 'control_failed' | 'configuration_unsupported'
    error: string
}
