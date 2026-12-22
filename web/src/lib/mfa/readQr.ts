// Decode locally; no camera stream, remote decoder, or image upload.
export async function readQr(file: File) {
    if (file.size > 12 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif|heic|heif)$/i.test(file.type)) throw new Error('Invalid image')
    const { default: jsQR } = await import('jsqr')
    const bitmap = await createImageBitmap(file)
    try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
        const w = canvas.width = Math.round(bitmap.width * scale)
        const h = canvas.height = Math.round(bitmap.height * scale)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Missing canvas')
        ctx.drawImage(bitmap, 0, 0, w, h)
        const raw = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data
        if (!raw || !/^otpauth:\/\/totp\//i.test(raw)) throw new Error('Missing TOTP QR')
        return raw
    } finally {
        bitmap.close()
    }
}
