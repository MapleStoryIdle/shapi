import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, extname, relative, isAbsolute, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { DATA_VIEW_LIMIT, DataImportSchema, type DisplayData } from '@hapi/protocol/schemas'
import { parseData } from '@hapi/protocol/dataView'

export async function readDisplayData({ path, ...options }: DisplayData) {
    const extension = extname(path).toLowerCase()
    if (extension !== '.csv' && extension !== '.json') throw Error('Only CSV and JSON are supported')
    const local = resolve(path)
    if (!(await lstat(local)).isFile()) throw Error('Expected a regular file')
    const target = await realpath(local)
    const roots = await Promise.all([process.cwd(), tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp'])].map(dir => realpath(dir)))
    if (!roots.some(root => {
        const rel = relative(root, target)
        return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
    })) throw Error('Expected a project or temporary file')
    const file = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
        const info = await file.stat()
        if (!info.isFile() || !info.size || info.size > DATA_VIEW_LIMIT) throw Error('Invalid file size')
        const bytes = Buffer.alloc(info.size)
        let offset = 0
        while (offset < bytes.length) {
            const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
            if (!bytesRead) throw Error('File changed')
            offset += bytesRead
        }
        if ((await file.stat()).size !== bytes.length) throw Error('File changed')
        const input = DataImportSchema.parse({
            ...options, title: options.title ?? basename(path).slice(0, 120),
            format: extension.slice(1), source: new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        })
        parseData(input)
        return input
    } finally {
        await file.close()
    }
}
