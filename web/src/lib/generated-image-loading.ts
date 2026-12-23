const storagePrefix = 'hapi:generated-image-loaded:'
const attemptedWithoutStorage = new Set<string>()

export function hasLoadedGeneratedImage(key: string): boolean {
    try {
        return attemptedWithoutStorage.has(key) || localStorage.getItem(storagePrefix + key) === '1'
    } catch {
        return attemptedWithoutStorage.has(key)
    }
}

export function markGeneratedImageLoaded(key: string): void {
    try {
        localStorage.setItem(storagePrefix + key, '1')
    } catch {
        attemptedWithoutStorage.add(key)
    }
}
