import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentMetadata } from '@hapi/protocol/schemas'
import { z } from 'zod'
import { GENERATED_IMAGE_CLEANUP_INTERVAL_MS, GENERATED_IMAGE_RETENTION_MS } from '../generatedImages/store'
import type { SyncEngine } from '../sync/syncEngine'
import { canUseDingTalkSession } from './bridge'
import type { DingTalkMediaClient } from './media'
import type { DingTalkAttachmentRef } from './messageContent'

const receiptSchema = z.object({
    namespace: z.string().min(1),
    machineId: z.string().min(1),
    sessionId: z.string().min(1),
    path: z.string().min(1),
    expiresAt: z.number()
})

type Receipt = z.infer<typeof receiptSchema>
type UploadEngine = Pick<SyncEngine, 'getSessionByNamespace' | 'getMachineByNamespace' | 'uploadFileBytes' | 'deleteDingTalkUpload'>

export class DingTalkUploads {
    private active = 0
    private sweeping: Promise<number> | null = null

    constructor(
        private readonly rootDir: string,
        private readonly engine: UploadEngine
    ) {}

    async prepare(
        namespace: string,
        sessionId: string,
        refs: DingTalkAttachmentRef[],
        robotCode: string | undefined,
        media: Pick<DingTalkMediaClient, 'download'>,
        signal: AbortSignal
    ): Promise<AttachmentMetadata[]> {
        if (this.active >= AGENT_REQUEST_LIMIT || signal.aborted) return []
        this.active++
        const attachments: AttachmentMetadata[] = []
        try {
            for (const ref of refs) {
                if (signal.aborted) break
                try {
                    const result = await media.download(ref, robotCode, signal)
                    if (signal.aborted) break
                    const session = this.engine.getSessionByNamespace(sessionId, namespace)
                    const machineId = session?.metadata?.machineId?.trim()
                    if (!canUseDingTalkSession(session) || !machineId || !this.engine.getMachineByNamespace(machineId, namespace)?.active) break

                    const upload = await this.engine.uploadFileBytes(sessionId, result.filename, result.bytes, result.mimeType)
                    if (!upload.success || !upload.path) continue
                    const id = randomUUID()
                    const receipt = { namespace, machineId, sessionId, path: upload.path, expiresAt: Date.now() + GENERATED_IMAGE_RETENTION_MS }
                    try {
                        await this.saveReceipt(id, receipt)
                    } catch {
                        await this.engine.deleteDingTalkUpload(receipt).catch(() => false)
                        continue
                    }
                    attachments.push({
                        id, path: upload.path, filename: result.filename, mimeType: result.mimeType, size: result.bytes.byteLength
                    })
                } catch {
                    // Never log download codes, URLs, authentication or raw HTTP errors.
                }
            }
            return attachments
        } finally {
            this.active--
        }
    }

    private async saveReceipt(id: string, receipt: Receipt): Promise<void> {
        await mkdir(this.rootDir, { recursive: true, mode: 0o700 })
        const temporary = join(this.rootDir, `${id}.tmp`)
        try {
            await writeFile(temporary, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' })
            await rename(temporary, join(this.rootDir, `${id}.json`))
        } finally {
            await rm(temporary, { force: true }).catch(() => undefined)
        }
    }

    pruneExpired(now = Date.now()): Promise<number> {
        if (this.sweeping) return this.sweeping
        this.sweeping = this.sweep(now).finally(() => { this.sweeping = null })
        return this.sweeping
    }

    private async sweep(now: number): Promise<number> {
        const entries = await readdir(this.rootDir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return []
            throw error
        })
        let removed = 0
        for (const entry of entries) {
            if (!entry.isFile() || !/^[a-f0-9-]{36}\.(json|tmp)$/.test(entry.name)) continue
            const file = join(this.rootDir, entry.name)
            if (entry.name.endsWith('.tmp')) {
                const info = await stat(file).catch(() => null)
                if (info && info.mtimeMs < now - GENERATED_IMAGE_RETENTION_MS) await rm(file, { force: true })
                continue
            }
            const receipt = receiptSchema.safeParse(await readFile(file, 'utf8').then(value => JSON.parse(value)).catch(() => null))
            if (!receipt.success || receipt.data.expiresAt > now) continue
            // Keep the receipt if the Runner is offline or deletion fails.
            if (await this.engine.deleteDingTalkUpload(receipt.data).catch(() => false)) {
                await rm(file, { force: true })
                removed++
            }
        }
        return removed
    }

    startCleanup(): () => void {
        const sweep = () => void this.pruneExpired().catch(() => console.warn('[DingTalk] Upload cleanup failed'))
        sweep()
        const timer = setInterval(sweep, GENERATED_IMAGE_CLEANUP_INTERVAL_MS)
        timer.unref()
        return () => clearInterval(timer)
    }
}
