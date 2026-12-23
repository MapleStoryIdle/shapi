import { z } from 'zod'

export const CapabilityTargetSchema = z.strictObject({
    provider: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
    action: z.string().regex(/^[a-z][a-z0-9.-]{0,63}$/),
    revision: z.number().int().positive()
})
export type CapabilityTarget = z.infer<typeof CapabilityTargetSchema>
