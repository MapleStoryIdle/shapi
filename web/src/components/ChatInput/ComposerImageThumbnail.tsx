import { ImageOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ImagePreview } from '@/components/ImagePreview'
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

    if (src) {
        return (
            <ImagePreview
                src={src}
                fileName={file.name}
                label={file.name}
                buttonClassName="grid size-[64px] shrink-0 place-items-center overflow-hidden rounded-xl bg-[var(--app-subtle-bg)] cursor-zoom-in"
                imageClassName="size-full object-cover"
                onImageError={() => setSrc(undefined)}
            />
        )
    }

    return (
        <span className="grid size-[64px] shrink-0 place-items-center overflow-hidden rounded-xl bg-[var(--app-subtle-bg)]">
            <ImageOff aria-hidden className="size-5 text-[var(--app-hint)]" />
        </span>
    )
}

export const removeImageClass = 'absolute right-0 top-0 grid size-6 place-items-center rounded-full bg-black/65 text-white hover:bg-black/80'
