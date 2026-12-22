/**
 * sessionStorage hand-off between the share picker (`/share`) and the
 * session mount (`SessionChat`).
 *
 * Existing sessions consume this tab-scoped ID on mount. New sessions use
 * the route's shareTransferId to populate their unsent draft instead, so
 * the first message cannot be seeded a second time after creation.
 *
 * The key is read **once** per mount; consume() returns the id and clears
 * the slot atomically so a refresh of /sessions/:id doesn't replay the
 * upload.
 */

export const SHARE_PENDING_TRANSFER_KEY = 'hapi.share.pendingTransferId'

export function setSharePendingTransfer(transferId: string): void {
    try {
        window.sessionStorage.setItem(SHARE_PENDING_TRANSFER_KEY, transferId)
    } catch {
        // Quota errors / disabled storage — caller proceeds without seed.
    }
}

export function consumeSharePendingTransfer(): string | null {
    try {
        const value = window.sessionStorage.getItem(SHARE_PENDING_TRANSFER_KEY)
        if (value) {
            window.sessionStorage.removeItem(SHARE_PENDING_TRANSFER_KEY)
        }
        return value
    } catch {
        return null
    }
}
