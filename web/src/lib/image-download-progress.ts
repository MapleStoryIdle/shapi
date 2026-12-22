export type ImageDownloadProgress = {
    loadedBytes: number
    totalBytes: number | null
    bytesPerSecond: number
}

export type ImageDownloadProgressListener = (progress: ImageDownloadProgress) => void

export function formatImageBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export async function readImageResponseBlob(
    response: Response,
    onProgress?: ImageDownloadProgressListener
): Promise<Blob> {
    if (!onProgress || !response.body) return response.blob()

    const declaredLength = Number(response.headers.get('content-length'))
    const totalBytes = Number.isSafeInteger(declaredLength) && declaredLength > 0 ? declaredLength : null
    const reader = response.body.getReader()
    const chunks: ArrayBuffer[] = []
    const startedAt = performance.now()
    let loadedBytes = 0
    onProgress({ loadedBytes, totalBytes, bytesPerSecond: 0 })
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = new Uint8Array(value.byteLength)
            chunk.set(value)
            chunks.push(chunk.buffer)
            loadedBytes += chunk.byteLength
            const elapsedSeconds = Math.max((performance.now() - startedAt) / 1000, 0.001)
            onProgress({ loadedBytes, totalBytes, bytesPerSecond: loadedBytes / elapsedSeconds })
        }
    } finally {
        reader.releaseLock()
    }
    return new Blob(chunks, { type: response.headers.get('content-type') ?? '' })
}
