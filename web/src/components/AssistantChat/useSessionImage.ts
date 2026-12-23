import { useEffect, useRef, useState } from 'react'
import type { ChatBlock } from '@/chat/types'
import { isPreviewableImageMimeType } from '@/lib/fileAttachments'

export type SessionImage = {
    blockId: string
    imageId: string
    claim: () => boolean
}

// A thread is keyed by session. Pick from the settled timeline, not from
// individual cards: several messages (or several photos) may mount together.
export function useSessionImage(blocks: readonly ChatBlock[], ready: boolean): SessionImage | null {
    const tail = useRef<string | null>(null)
    const [selected, setSelected] = useState<SessionImage | null>(null)
    useEffect(() => {
        const last = blocks.at(-1)
        if (!ready || !last || last.id === tail.current) return
        // Opening a cached thread starts a latest-page refresh in a parent effect.
        const timer = setTimeout(() => {
            const previous = tail.current
            tail.current = last.id
            for (let index = blocks.length - 1; index >= 0; index--) {
                const block = blocks[index]
                if (block.id === previous) break
                const imageId = block.kind === 'generated-image' ? block.imageId
                    : block.kind === 'user-text' ? block.attachments?.findLast(file =>
                        !file.path.startsWith('native-codex:') && isPreviewableImageMimeType(file.mimeType))?.id
                    : undefined
                if (!imageId) continue
                let claimed = false
                setSelected(current => current?.blockId === block.id && current.imageId === imageId ? current : {
                    blockId: block.id,
                    imageId,
                    claim: () => {
                        if (claimed) return false
                        claimed = true
                        return true
                    }
                })
                break
            }
        }, 0)
        return () => clearTimeout(timer)
    }, [blocks, ready])
    return ready ? selected : null
}
