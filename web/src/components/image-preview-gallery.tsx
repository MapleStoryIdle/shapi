import { createContext, useContext, useState, type ReactNode } from 'react'

export type ImagePreviewGalleryItem = {
    src: string
    fileName: string
    label: string
}

function createGalleryStore() {
    const groups = new Map<string, Map<HTMLButtonElement, ImagePreviewGalleryItem>>()
    const listeners = new Map<string, Set<() => void>>()
    const pending = new Map<string, Set<() => void>>()
    const change = (turn: string) => listeners.get(turn)?.forEach((listener) => listener())
    return {
        register(turn: string, button: HTMLButtonElement, item: ImagePreviewGalleryItem) {
            const group = groups.get(turn) ?? new Map()
            group.set(button, item)
            groups.set(turn, group)
            change(turn)
            return () => {
                group.delete(button)
                if (group.size === 0) groups.delete(turn)
                change(turn)
            }
        },
        read(turn: string) {
            const ordered = Array.from(groups.get(turn) ?? []).sort(([left], [right]) => {
                if (left === right) return 0
                return (left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1
            })
            return ordered.map(([, item]) => item)
        },
        registerPending(turn: string, load: () => void) {
            const group = pending.get(turn) ?? new Set()
            group.add(load)
            pending.set(turn, group)
            return () => {
                group.delete(load)
                if (group.size === 0) pending.delete(turn)
            }
        },
        loadPending(turn: string) {
            pending.get(turn)?.forEach((load) => load())
        },
        subscribe(turn: string, listener: () => void) {
            const group = listeners.get(turn) ?? new Set()
            group.add(listener)
            listeners.set(turn, group)
            return () => {
                group.delete(listener)
                if (group.size === 0) listeners.delete(turn)
            }
        }
    }
}

const ImageGalleryStore = createContext<ReturnType<typeof createGalleryStore> | null>(null)
export const ImageGalleryTurn = createContext<string | undefined>(undefined)

export function ImageGalleryProvider({ children }: { children: ReactNode }) {
    const [store] = useState(createGalleryStore)
    return <ImageGalleryStore.Provider value={store}>{children}</ImageGalleryStore.Provider>
}

export function useImageGallery() {
    const store = useContext(ImageGalleryStore)
    const turn = useContext(ImageGalleryTurn)
    return { store, turn }
}
