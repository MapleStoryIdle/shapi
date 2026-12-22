import { z } from 'zod'
import { isObject } from '@hapi/protocol'
import { detectImageMimeType } from '../generatedImages/store'
import type { DingTalkAttachmentRef } from './messageContent'

const API = 'https://api.dingtalk.com/v1.0'
export const MAX_DINGTALK_FILE_BYTES = 10 * 1024 * 1024
const HTTP_TIMEOUT_MS = 15_000
const BOT_API_TIMEOUT_MS = 5_000

const tokenSchema = z.object({ accessToken: z.string().min(1), expireIn: z.number().positive().finite() })
const downloadSchema = z.object({
    downloadUrl: z.string().max(8192).url(),
    fieldName: z.string().optional(),
    fileName: z.string().optional()
})
type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>

function secureDownloadUrl(value: string): URL {
    const url = new URL(value)
    const host = url.hostname
    const allowed = host === 'dingtalk.com' || host.endsWith('.dingtalk.com')
        || /^(?:[a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/.test(host) && !host.includes('-internal.')
    if (!allowed || !['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password || url.hash) {
        throw new Error('Unsupported DingTalk download location')
    }
    // Older OSS signed URLs use http in the API response. Never fetch them
    // without TLS; keep the signed path and query intact.
    url.protocol = 'https:'
    return url
}

async function readBytes(response: Response): Promise<Uint8Array> {
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_DINGTALK_FILE_BYTES) {
        await response.body?.cancel()
        throw new Error('DingTalk download unavailable or too large')
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
        for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            size += value.byteLength
            if (size > MAX_DINGTALK_FILE_BYTES) throw new Error('DingTalk download too large')
            chunks.push(value)
        }
    } finally {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
    }
    if (!size) throw new Error('Empty DingTalk download')
    return Buffer.concat(chunks, size)
}

function safeFilename(value: string | undefined, fallback: string): string {
    const sanitized = value?.replace(/[^\p{L}\p{N}_.-]/gu, '_').replace(/^[.-]+/, '').slice(0, 120)
    return sanitized || fallback
}

export class DingTalkMediaClient {
    private cachedToken: { value: string; expiresAt: number } | null = null

    constructor(
        private readonly appKey: string,
        private readonly appSecret: string,
        private readonly request: Fetch = fetch
    ) {}

    private async getToken(signal: AbortSignal): Promise<string> {
        if (this.cachedToken && this.cachedToken.expiresAt > Date.now()) return this.cachedToken.value
        const response = await this.request(`${API}/oauth2/accessToken`, {
            method: 'POST',
            redirect: 'error',
            signal,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ appKey: this.appKey, appSecret: this.appSecret })
        })
        if (!response.ok) throw new Error('DingTalk token request failed')
        const token = tokenSchema.parse(await response.json())
        this.cachedToken = {
            value: token.accessToken,
            expiresAt: Date.now() + Math.max(0, Math.min(token.expireIn, 7200) - 60) * 1000
        }
        return token.accessToken
    }

    async callCard(
        path: '/card/instances' | '/card/instances/deliver' | '/card/streaming',
        method: 'POST' | 'PUT',
        body: Record<string, unknown>
    ): Promise<void> {
        const signal = AbortSignal.timeout(BOT_API_TIMEOUT_MS)
        const token = await this.getToken(signal)
        const response = await this.request(`${API}${path}`, {
            method,
            redirect: 'error',
            signal,
            headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
            body: JSON.stringify(body)
        })
        if (response.status === 401) this.cachedToken = null
        if (!response.ok) {
            await response.body?.cancel().catch(() => undefined)
            throw new Error('DingTalk card request failed')
        }
        const result: unknown = await response.json().catch(() => null)
        if (!isObject(result) || result.success === false || result.result === false ||
            Array.isArray(result.result) && result.result.some(item => isObject(item) && item.success === false) ||
            method === 'PUT' && result.success !== true && result.result !== true) {
            throw new Error('DingTalk rejected the card')
        }
        // Updating an undelivered card can succeed. Require a receipt for the target first.
        if (path === '/card/instances/deliver') {
            const receipt = result.result
            const accepted = Array.isArray(receipt)
                ? receipt.length > 0 && receipt.every(item => isObject(item) && item.success === true)
                : receipt === true || (isObject(receipt) ? receipt.success === true : result.success === true)
            if (!accepted) throw new Error('DingTalk rejected the card delivery')
        }
    }

    async download(ref: DingTalkAttachmentRef, robotCode: string | undefined, signal: AbortSignal): Promise<{
        bytes: Uint8Array
        filename: string
        mimeType: string
    }> {
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(HTTP_TIMEOUT_MS)])
        const token = await this.getToken(requestSignal)
        const response = await this.request(`${API}/robot/messageFiles/download`, {
            method: 'POST',
            redirect: 'error',
            signal: requestSignal,
            headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
            body: JSON.stringify({ robotCode: robotCode ?? this.appKey, downloadCode: ref.downloadCode })
        })
        if (response.status === 401) this.cachedToken = null
        if (!response.ok) throw new Error('DingTalk did not provide the file')
        const { downloadUrl, fieldName, fileName } = downloadSchema.parse(await response.json())
        const file = await this.request(secureDownloadUrl(downloadUrl), { redirect: 'error', signal: requestSignal })
        const bytes = await readBytes(file)
        const imageMimeType = detectImageMimeType(bytes)
        if (ref.kind === 'picture' && !imageMimeType) throw new Error('Invalid DingTalk image')
        const ext = imageMimeType?.split('/')[1]
        const imageName = `image.${ext === 'jpeg' ? 'jpg' : ext}`
        const isPdf = Buffer.from(bytes.subarray(0, 5)).toString() === '%PDF-'
        return {
            bytes,
            filename: safeFilename(ref.filename ?? fileName ?? fieldName, imageMimeType ? imageName : isPdf ? 'attachment.pdf' : 'attachment'),
            mimeType: imageMimeType ?? (isPdf ? 'application/pdf' : 'application/octet-stream')
        }
    }

    clearExpiredToken(now = Date.now()): void {
        if (this.cachedToken && this.cachedToken.expiresAt <= now) this.cachedToken = null
    }
}
