import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { CreateMachineDirectoryRequestSchema, type CreateMachineDirectoryResult } from '@hapi/protocol/schemas'
import { mkdirProtected, protectedPath } from '@/macHelper/client'

export function isWithinWorkspaceRoots(roots: readonly string[], path: string): boolean {
    return roots.some(root => {
        const rel = relative(root, path)
        return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
    })
}

export async function createWorkspaceDirectory(
    roots: readonly string[] | undefined, input: unknown
): Promise<CreateMachineDirectoryResult> {
    if (!roots?.length) return { success: false, error: 'denied' }
    const request = CreateMachineDirectoryRequestSchema.safeParse(input)
    if (!request.success || !isAbsolute(request.data.path) || request.data.path.split(/[\\/]/).includes('..')) {
        return { success: false, error: 'invalid' }
    }
    try {
        // Never create missing ancestors or follow a symlink in the requested child slot.
        const parent = protectedPath(request.data.path) ? request.data.path : await realpath(request.data.path)
        if (!isWithinWorkspaceRoots(roots, parent)) return { success: false, error: 'denied' }
        const location = protectedPath(join(parent, request.data.name))
        if (location) {
            await mkdirProtected(location)
            return { success: true }
        }
        await mkdir(join(parent, request.data.name), { recursive: false })
        return { success: true }
    } catch (error) {
        if (error instanceof Error && (error.message === 'exists' || error.message === 'denied')) return { success: false, error: error.message }
        const code = error instanceof Error && 'code' in error ? error.code : undefined
        switch (code) {
            case 'EEXIST': return { success: false, error: 'exists' }
            case 'EROFS': case 'EACCES': case 'EPERM': return { success: false, error: 'denied' }
            case 'ENOENT': case 'ENOTDIR': return { success: false, error: 'unavailable' }
            case 'ENAMETOOLONG': case 'EINVAL': return { success: false, error: 'invalid' }
            default: return { success: false, error: 'failed' }
        }
    }
}
