import { ImageOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { isPreviewableImageMimeType } from '@/lib/fileAttachments'

export function ComposerImageThumbnail({ file }: { file: File }) {
    const [src, setSrc] = useState<string>()

    useEffect(() => {
        if (!isPreviewableImageMimeType(file.type)) {
            setSrc(undefined)
            return
        }
        const url = URL.createObjectURL(file)
        setSrc(url)
        return () => URL.revokeObjectURL(url)
    }, [file])

    return (
        <span className="grid size-[64px] shrink-0 place-items-center overflow-hidden rounded-xl bg-[var(--app-subtle-bg)]">
            {src ? (
                <img src={src} alt="" className="size-full object-cover" decoding="async" onError={() => setSrc(undefined)} />
            ) : (
                <ImageOff aria-hidden className="size-5 text-[var(--app-hint)]" />
            )}
        </span>
    )
}

export const removeImageClass = 'absolute right-0 top-0 grid size-6 place-items-center rounded-full bg-black/65 text-white hover:bg-black/80'
