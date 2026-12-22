import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { protectedPath, readProtected } from '@/macHelper/client'

export const inside = (root: string, target: string) => {
    const path = relative(root, target)
    return path !== '..' && !path.startsWith('../') && !path.startsWith('..\\') && !isAbsolute(path)
}

export async function readSourceFile(root: string, path: string) {
    const target = resolve(root, path)
    if (!inside(root, target)) throw new Error('Path outside session directory')
    const location = protectedPath(target)
    if (location) {
        const { bytes } = await readProtected(location)
        if (bytes.includes(0)) throw new Error('Binary file')
        return { version: createHash('sha256').update(bytes).digest('hex'), content: bytes.toString('utf8') }
    }
    const canonical = await realpath(target)
    if (!inside(root, canonical)) throw new Error('Path outside session directory')
    const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
        const info = await file.stat()
        if (!info.isFile()) throw new Error('Not a regular file')
        if (info.size > 2 * 1024 * 1024) throw new Error('File exceeds 2 MiB')
        const bytes = Buffer.alloc(info.size)
        let offset = 0
        while (offset < info.size) {
            const { bytesRead } = await file.read(bytes, offset, info.size - offset, offset)
            if (!bytesRead) break
            offset += bytesRead
        }
        if (bytes.subarray(0, offset).includes(0)) throw new Error('Binary file')
        return { version: createHash('sha256').update(bytes.subarray(0, offset)).digest('hex'), content: bytes.toString('utf8', 0, offset) }
    } finally {
        await file.close()
    }
}
