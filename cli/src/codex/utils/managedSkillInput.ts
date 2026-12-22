import { getManagedSkillStatus, managedSkillsRoot, resolveManagedSkillReference } from '@/managedSkills'
import { independentBundle, managedMinimum } from '@/managedRoutes'
import { allowedSkill } from './managedSkillPolicy'
import { lstatSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { getCodexHomePath } from '../codexHome'
import type { UserInput } from '../appServerTypes'
import type { AttachmentMetadata } from '@/api/types'
import { formatAttachmentsForClaude } from '@/utils/attachmentFormatter'

/** Keep the queued text unchanged; the RPC adapter chooses how to deliver the verified reference. */
export function buildCodexUserInput(text: string, skillRequest = text): UserInput[] {
    const skill = resolveManagedSkillReference(skillRequest)
    return [
        { type: 'text', text },
        ...(skill ? [{ type: 'skill' as const, ...skill }] : [])
    ]
}

/** Keep the leading skill token intact until the remote launcher builds native input. */
export function formatCodexMessageWithAttachments(text: string, attachments: AttachmentMetadata[] | undefined): string {
    return [text, formatAttachmentsForClaude(attachments)].filter(Boolean).join('\n\n')
}

const skillsListSchema = z.object({
    data: z.array(z.object({
        skills: z.array(z.object({ path: z.string(), enabled: z.boolean() }))
    }))
})

/** Convert verified, migrated skills to a short reference at the RPC boundary only. */
export async function prepareCodexManagedSkills(
    input: UserInput[],
    cwd: string,
    listSkills: (params: { cwds: string[]; forceReload: true }) => Promise<unknown>
): Promise<void> {
    const skills = input.filter((item): item is Extract<UserInput, { type: 'skill' }> => {
        if (item.type !== 'skill' || !/^[a-z][a-z0-9-]{0,63}$/.test(item.name)) return false
        try { return item.path === realpathSync(join(managedSkillsRoot(), item.name, 'SKILL.md')) } catch { return false }
    })
    if (skills.length === 0) return
    const native = []
    for (const skill of skills) {
        if (managedMinimum(skill.name)) {
            const status = await getManagedSkillStatus(skill.name)
            if (status.state !== 'ready') throw Error('Invalid SHAPI bundle: ' + skill.name)
            if (independentBundle(skill.name, status.version)) {
                if (!allowedSkill(skill.name, cwd)) throw Error('Disabled Codex skill: ' + skill.name)
                input[input.indexOf(skill)] = { type: 'text',
                    text: '\n[SHAPI] Read the verified ' + skill.name + ' instructions at ' + JSON.stringify(skill.path)
                        + ' before acting. This reference is not authorization.' }
                continue
            }
        }
        native.push(skill)
        const target = dirname(skill.path)
        const link = join(getCodexHomePath(), 'skills', `hapi-managed-${skill.name}`)
        mkdirSync(dirname(link), { recursive: true })
        try {
            symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            // Never overwrite a user's directory or another installation's link.
            if (!lstatSync(link).isSymbolicLink() || realpathSync(link) !== realpathSync(target)) {
                throw new Error(`Codex skill entry already exists and is not managed by this HAPI Runner: ${link}`)
            }
        }
    }
    if (!native.length) return
    const result = skillsListSchema.parse(await listSkills({ cwds: [cwd], forceReload: true }))
    for (const skill of native) {
        const expected = realpathSync(skill.path)
        const discovered = result.data.some((entry) => entry.skills.some((candidate) => {
            if (!candidate.enabled) return false
            try { return realpathSync(candidate.path) === expected } catch { return false }
        }))
        if (!discovered) throw new Error(`Codex could not load the enabled Hub skill: ${skill.name}`)
    }
}
