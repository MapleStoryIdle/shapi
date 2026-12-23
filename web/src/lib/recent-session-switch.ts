import { z } from 'zod'
import type { RefObject } from 'react'
import type { CodexLocalSessionContextResponse } from '@/types/api'

const sessionFields = {
    sessionId: z.string().min(1),
    title: z.string(),
    flavor: z.string().nullable()
}
const recentSessionSchema = z.discriminatedUnion('type', [
    z.object({ ...sessionFields, type: z.literal('managed'), machineId: z.string().nullable() }),
    z.object({ ...sessionFields, type: z.literal('native-codex'), machineId: z.string().min(1) })
])

export type RecentSession = z.infer<typeof recentSessionSchema>
export type ReadingPosition = { id: string; topOffset?: number; bottomOffset?: number }
export type NativeReadingWindow = {
    tail: CodexLocalSessionContextResponse
    window: CodexLocalSessionContextResponse
}
export type QuickSwitchReadingPosition = {
    key: string
    capture: RefObject<(() => ReadingPosition | null) | null>
}

const MAX_RECENT_SESSIONS = 5
const recentSessionsSchema = z.array(recentSessionSchema).max(MAX_RECENT_SESSIONS)
const storagePermissionFallback = new Map<string, RecentSession[]>()
const readingPositions = new Map<string, ReadingPosition>()
const nativeReadingWindows = new Map<string, NativeReadingWindow>()
let restoreRequest: { key: string; expiresAt: number } | null = null

export function recentSessionScope(baseUrl: string, user: { id: number; workspaceId?: string }, machineId: string | null): string {
    return 'hapi.recent-sessions.v1.' + JSON.stringify([baseUrl, user.workspaceId ?? null, user.id, machineId])
}

export function recentSessionKey(scope: string, session: Pick<RecentSession, 'type' | 'sessionId'>): string {
    return JSON.stringify([scope, session.type, session.sessionId])
}

export function readRecentSessions(scope: string): RecentSession[] {
    const fallback = storagePermissionFallback.get(scope)
    if (fallback) return fallback
    try {
        const raw = localStorage.getItem(scope)
        const result = recentSessionsSchema.safeParse(raw ? JSON.parse(raw) : [])
        return result.success ? result.data : []
    } catch {
        return []
    }
}

// Only keep a per-tab pointer. Resolve it against the signed-in user's
// existing recent list so a forgotten session cannot be reopened here.
type WorkspaceUser = { id: number; workspaceId?: string }
const pointer = z.object({ key: z.string(), machineId: z.string().nullable() })

export function rememberWorkspaceSession(baseUrl: string, user: WorkspaceUser, session: RecentSession) {
    if (!window.matchMedia?.('(min-width: 1024px)').matches) return
    const scope = recentSessionScope(baseUrl, user, session.machineId)
    try {
        sessionStorage.setItem(recentSessionScope(baseUrl, user, null) + '.desktop',
            JSON.stringify({ key: recentSessionKey(scope, session), machineId: session.machineId }))
    } catch { /* Private browsing: fall back to the session list. */ }
}

export function readWorkspaceSession(baseUrl: string, user: WorkspaceUser) {
    try {
        const raw = sessionStorage.getItem(recentSessionScope(baseUrl, user, null) + '.desktop')
        if (!raw) return
        const { key, machineId } = pointer.parse(JSON.parse(raw))
        const scope = recentSessionScope(baseUrl, user, machineId)
        return readRecentSessions(scope).find(item => recentSessionKey(scope, item) === key)
    } catch { return undefined }
}

function writeRecentSessions(scope: string, sessions: RecentSession[]): void {
    try {
        localStorage.setItem(scope, JSON.stringify(sessions))
        storagePermissionFallback.delete(scope)
    } catch {
        storagePermissionFallback.set(scope, sessions)
    }
}

export function rememberRecentSession(scope: string, session: RecentSession): RecentSession[] {
    const key = recentSessionKey(scope, session)
    const next = [session, ...readRecentSessions(scope).filter(item => recentSessionKey(scope, item) !== key)]
        .slice(0, MAX_RECENT_SESSIONS)
    writeRecentSessions(scope, next)
    return next
}

export function forgetRecentSession(scope: string, session: RecentSession): RecentSession[] {
    const key = recentSessionKey(scope, session)
    const next = readRecentSessions(scope).filter(item => recentSessionKey(scope, item) !== key)
    readingPositions.delete(key)
    nativeReadingWindows.delete(key)
    writeRecentSessions(scope, next)
    return next
}

export function prepareRecentSessionSwitch(from: string, to: string, position: ReadingPosition | null, window?: NativeReadingWindow): void {
    readingPositions.delete(from)
    nativeReadingWindows.delete(from)
    if (position) {
        readingPositions.set(from, position)
        const oldest = readingPositions.keys().next().value
        if (readingPositions.size > 20 && oldest !== undefined) readingPositions.delete(oldest)
        if (window) {
            // Native older pages are local to the detail view, unlike managed
            // history. Reuse only windows the user has already fetched.
            nativeReadingWindows.set(from, window)
            const oldestWindow = nativeReadingWindows.keys().next().value
            if (nativeReadingWindows.size > MAX_RECENT_SESSIONS && oldestWindow !== undefined) {
                nativeReadingWindows.delete(oldestWindow)
            }
        }
    }
    restoreRequest = { key: to, expiresAt: Date.now() + 30_000 }
}

export function getQuickSwitchNativeReadingWindow(key: string): NativeReadingWindow | undefined {
    return restoreRequest?.key === key && restoreRequest.expiresAt > Date.now()
        ? nativeReadingWindows.get(key) : undefined
}

export function takeQuickSwitchReadingPosition(key: string): ReadingPosition | null {
    if (!restoreRequest || restoreRequest.key !== key) return null
    const { expiresAt } = restoreRequest
    restoreRequest = null
    return expiresAt > Date.now() ? readingPositions.get(key) ?? null : null
}
