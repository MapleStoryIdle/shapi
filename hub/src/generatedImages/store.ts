import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_GENERATED_IMAGE_BYTES = 25 * 1024 * 1024
const MAX_IMAGE_ID_LENGTH = 256
const MAX_FILE_NAME_LENGTH = 255

export const GENERATED_IMAGE_RETENTION_MS = 3 * 24 * 60 * 60 * 1000
export const GENERATED_IMAGE_CLEANUP_INTERVAL_MS = 60 * 60 * 1000

const SUPPORTED_IMAGE_MIME_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif'
])

type GeneratedImageMetadata = {
    mimeType: string
    fileName: string
    contentHash?: string
}

export type GeneratedImageStoreInput = {
    namespace: string
    imageId: string
    mimeType: string
    fileName: string
    bytes: Uint8Array | ArrayBuffer
}

export type StoredGeneratedImage = {
    bytes: Buffer
    mimeType: string
    fileName: string
}

export function detectImageMimeType(bytes: Uint8Array): string | null {
    if (bytes.length >= 8
        && bytes[0] === 0x89
        && bytes[1] === 0x50
        && bytes[2] === 0x4e
        && bytes[3] === 0x47
        && bytes[4] === 0x0d
        && bytes[5] === 0x0a
        && bytes[6] === 0x1a
        && bytes[7] === 0x0a) {
        return 'image/png'
    }

    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg'
    }

    if (bytes.length >= 6) {
        const header = ascii(bytes, 0, 6)
        if (header === 'GIF87a' || header === 'GIF89a') {
            return 'image/gif'
        }
    }

    if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') {
        return 'image/webp'
    }

    if (bytes.length >= 12
        && bytes[0] === 0x00
        && bytes[1] === 0x00
        && bytes[2] === 0x00
        && ascii(bytes, 4, 8) === 'ftyp'
        && (ascii(bytes, 8, 12) === 'avif' || ascii(bytes, 8, 12) === 'avis')) {
        return 'image/avif'
    }

    return null
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
    return String.fromCharCode(...bytes.subarray(start, end))
}

function normalizeBytes(value: Uint8Array | ArrayBuffer): Buffer {
    return value instanceof ArrayBuffer
        ? Buffer.from(value)
        : Buffer.from(value.buffer, value.byteOffset, value.byteLength)
}

function normalizeFileName(fileName: string): string {
    const sanitized = fileName
        .replace(/[\\/]/g, '_')
        .replace(/[\u0000-\u001f\u007f]/g, '_')
        .trim()
        .slice(0, MAX_FILE_NAME_LENGTH)
    return sanitized || 'generated-image'
}

function assetKey(namespace: string, imageId: string): string {
    return createHash('sha256').update(namespace).update('\0').update(imageId).digest('hex')
}

function contentBlobPath(root: string, namespace: string, contentHash: string): string {
    return join(root, `blob-${assetKey(namespace, contentHash)}.image`)
}

function readContentHash(metadata: Partial<GeneratedImageMetadata>): string | null {
    return typeof metadata.contentHash === 'string' && /^[a-f0-9]{64}$/.test(metadata.contentHash)
        ? metadata.contentHash
        : null
}

async function writeAtomically(path: string, contents: string | Uint8Array): Promise<void> {
    const temporaryPath = `${path}.${randomUUID()}.tmp`
    try {
        await writeFile(temporaryPath, contents, { mode: 0o600 })
        await rename(temporaryPath, path)
    } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined)
    }
}

/**
 * Image IDs retain their own display metadata; equal bytes share one blob
 * within a workspace. Legacy images are still readable by their original IDs.
 */
export class GeneratedImageStore {
    private readonly blobTasks = new Map<string, Promise<void>>()

    constructor(private readonly rootDir: string) {}

    async persist(input: GeneratedImageStoreInput): Promise<void> {
        if (!input.namespace || input.namespace.length > MAX_IMAGE_ID_LENGTH) {
            throw new Error('Invalid generated image namespace')
        }
        if (!input.imageId || input.imageId.length > MAX_IMAGE_ID_LENGTH) {
            throw new Error('Invalid generated image id')
        }
        if (!SUPPORTED_IMAGE_MIME_TYPES.has(input.mimeType)) {
            throw new Error('Unsupported generated image type')
        }

        const bytes = normalizeBytes(input.bytes)
        if (bytes.length === 0 || bytes.length > MAX_GENERATED_IMAGE_BYTES) {
            throw new Error('Generated image is too large')
        }
        if (detectImageMimeType(bytes) !== input.mimeType) {
            throw new Error('Generated image content does not match its MIME type')
        }

        const key = assetKey(input.namespace, input.imageId)
        const contentHash = createHash('sha256').update(bytes).digest('hex')
        const imagePath = contentBlobPath(this.rootDir, input.namespace, contentHash)
        const metadataPath = join(this.rootDir, `${key}.json`)
        const metadata: GeneratedImageMetadata = {
            mimeType: input.mimeType,
            fileName: normalizeFileName(input.fileName),
            contentHash
        }

        await mkdir(this.rootDir, { recursive: true, mode: 0o700 })
        await this.withBlob(imagePath, async () => {
            try {
                const now = new Date()
                await utimes(imagePath, now, now)
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
                await writeAtomically(imagePath, bytes)
            }
            await writeAtomically(metadataPath, JSON.stringify(metadata))
        })
    }

    // Serialize same-content uploads and expiration. A reuse must not race
    // with cleanup deleting the blob after the alias is published.
    private async withBlob(path: string, operation: () => Promise<void>): Promise<void> {
        const task = (this.blobTasks.get(path) ?? Promise.resolve()).then(operation)
        const settled = task.catch(() => {})
        this.blobTasks.set(path, settled)
        try {
            await task
        } finally {
            if (this.blobTasks.get(path) === settled) this.blobTasks.delete(path)
        }
    }

    async getContentHash(namespace: string, imageId: string): Promise<string | null> {
        if (!namespace || !imageId || imageId.length > MAX_IMAGE_ID_LENGTH) return null
        try {
            const metadata = await this.readMetadata(assetKey(namespace, imageId))
            return readContentHash(metadata)
        } catch {
            return null
        }
    }

    private async readMetadata(key: string): Promise<Partial<GeneratedImageMetadata>> {
        return JSON.parse(await readFile(join(this.rootDir, `${key}.json`), 'utf8')) as Partial<GeneratedImageMetadata>
    }

    async read(namespace: string, imageId: string): Promise<StoredGeneratedImage | null> {
        if (!namespace || !imageId || imageId.length > MAX_IMAGE_ID_LENGTH) {
            return null
        }

        const key = assetKey(namespace, imageId)
        try {
            const metadata = await this.readMetadata(key)
            const contentHash = readContentHash(metadata)
            const bytes = await readFile(contentHash
                ? contentBlobPath(this.rootDir, namespace, contentHash)
                : join(this.rootDir, `${key}.image`))
            if (!SUPPORTED_IMAGE_MIME_TYPES.has(metadata.mimeType ?? '')
                || typeof metadata.fileName !== 'string'
                || detectImageMimeType(bytes) !== metadata.mimeType) {
                return null
            }

            return {
                bytes,
                mimeType: metadata.mimeType,
                fileName: normalizeFileName(metadata.fileName)
            }
        } catch {
            return null
        }
    }

    /** Removes complete image records (and stale orphan files) older than the retention period. */
    async pruneExpired(now: number = Date.now(), retentionMs: number = GENERATED_IMAGE_RETENTION_MS): Promise<number> {
        const cutoff = now - retentionMs
        const records = new Map<string, { paths: string[]; latestModifiedAt: number }>()

        try {
            const entries = await readdir(this.rootDir, { withFileTypes: true })
            for (const entry of entries) {
                if (!entry.isFile()) continue
                const match = /^([a-f0-9]{64})\.(image|json)$/.exec(entry.name)
                const isBlob = /^blob-[a-f0-9]{64}\.image$/.test(entry.name)
                if (!match && !isBlob) continue

                const path = join(this.rootDir, entry.name)
                let modifiedAt: number
                try {
                    modifiedAt = (await stat(path)).mtimeMs
                } catch {
                    continue
                }

                if (!match) {
                    // A shared blob is refreshed before its new alias is saved.
                    // Keep it past alias expiry so that live aliases retain their bytes.
                    if (modifiedAt < cutoff - GENERATED_IMAGE_CLEANUP_INTERVAL_MS) {
                        await this.withBlob(path, async () => {
                            const current = await stat(path).catch(() => null)
                            if (current && current.mtimeMs < cutoff - GENERATED_IMAGE_CLEANUP_INTERVAL_MS) {
                                await rm(path, { force: true })
                            }
                        })
                    }
                    continue
                }

                const key = match[1]
                const record = records.get(key) ?? { paths: [], latestModifiedAt: modifiedAt }
                record.paths.push(path)
                record.latestModifiedAt = Math.max(record.latestModifiedAt, modifiedAt)
                records.set(key, record)
            }
        } catch {
            return 0
        }

        let deleted = 0
        for (const record of records.values()) {
            if (record.latestModifiedAt >= cutoff) continue
            await Promise.all(record.paths.map((path) => rm(path, { force: true })))
            deleted += 1
        }
        return deleted
    }
}
