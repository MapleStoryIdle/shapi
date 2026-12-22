import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, type ApiClient } from '@/api/client'
import { openVault, sealVault, type UnlockedVault } from '@/lib/mfa/vault'
import { deviceKey, forgetDevice, readTrust, supportsDeviceTrust, trustDevice, type DeviceTrust } from '@/lib/mfa/deviceTrust'
import type { MfaEntry } from '@/lib/mfa/totp'

type VaultApi = Pick<ApiClient, 'getMfaVault' | 'putMfaVault'>
type Lock = (message?: string) => void

// Sensitive state is intentionally scoped to one mounted, authenticated screen.
// Neither React Query nor browser storage should retain decrypted entries.
export function useMfaVault(api: VaultApi, workspaceId: string, lock: Lock, editing: boolean, scope: string) {
    const [exists, setExists] = useState<boolean | null>(null)
    const [vault, setVault] = useState<UnlockedVault | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [offline, setOffline] = useState(false)
    const [canTrust, setCanTrust] = useState(false)
    const [trusted, setTrusted] = useState<DeviceTrust | null>(null)
    const [notice, setNotice] = useState('')
    const request = useRef<AbortController | null>(null)

    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        request.current = controller
        void supportsDeviceTrust().then(value => { if (!signal.aborted) setCanTrust(value) })
        void api.getMfaVault(undefined, signal).then(snapshot => {
            if (signal.aborted) return
            if (workspaceId !== snapshot.workspaceId) {
                setError('mfa.access')
                return
            }
            setTrusted(readTrust(scope, snapshot.vault?.salt))
            setExists(snapshot.revision !== 0)
        }).catch(() => { if (!signal.aborted) setError('mfa.loadFailed') })
        return () => controller.abort()
    }, [api, workspaceId, scope])

    useEffect(() => {
        if (!trusted) return
        function refresh() {
            if (trusted) setTrusted(readTrust(scope, trusted.salt))
        }
        // The 30-day period exceeds the browser's signed 32-bit timer limit.
        const timer = window.setTimeout(refresh, Math.min(86400000, Math.max(0, trusted.expires - Date.now())))
        window.addEventListener('storage', refresh)
        window.addEventListener('focus', refresh)
        return () => {
            window.clearTimeout(timer)
            window.removeEventListener('storage', refresh)
            window.removeEventListener('focus', refresh)
        }
    }, [scope, trusted])

    function revoke() {
        try {
            forgetDevice(scope)
            setTrusted(null)
            setNotice('')
        } catch {
            setNotice('mfa.forgetFailed')
        }
    }

    // One foreground device poll reads only the revision unless a peer changed it.
    useEffect(() => {
        if (!vault || busy || editing) return
        const controller = new AbortController()
        const { signal } = controller
        let pending = false
        const sync = async () => {
            if (document.hidden || pending) return
            pending = true
            try {
                const remote = await api.getMfaVault(vault.revision, signal)
                if (signal.aborted) return
                if (remote.workspaceId !== workspaceId) return lock('mfa.access')
                setOffline(false)
                if (remote.revision === vault.revision) return
                try {
                    const next = await openVault(remote, vault)
                    if (!signal.aborted) setVault(next)
                } catch {
                    if (!signal.aborted) lock('mfa.changed')
                }
            } catch (err) {
                if (signal.aborted) return
                if (err instanceof ApiError && [401, 403].includes(err.status)) lock('mfa.access')
                else setOffline(true)
            } finally {
                pending = false
            }
        }
        const timer = window.setInterval(sync, 12_000)
        window.addEventListener('focus', sync)
        document.addEventListener('visibilitychange', sync)
        return () => {
            controller.abort()
            window.clearInterval(timer)
            window.removeEventListener('focus', sync)
            document.removeEventListener('visibilitychange', sync)
        }
    }, [api, busy, editing, lock, vault, workspaceId])

    const saving = useRef(false)
    async function submit(entries: MfaEntry[], options: {
        password?: string; currentPassword?: string; trust?: boolean; useDevice?: boolean
    } = {}) {
        const { password, currentPassword, trust, useDevice } = options
        const signal = request.current?.signal
        if (!signal || signal.aborted || saving.current || exists === null) return false
        saving.current = true
        setBusy(true)
        setError('')
        setNotice('')
        async function finish(opened: UnlockedVault, signal: AbortSignal) {
            if (trust && password && !vault) {
                try {
                    const record = await trustDevice(scope, opened.salt, password, signal)
                    setTrusted(record)
                } catch (err) {
                    if (signal.aborted) return false
                    setNotice(err instanceof Error && err.name === 'NotAllowedError' ? 'mfa.trustCancelled' : 'mfa.trustFailed')
                }
            }
            if (signal.aborted) return false
            setVault(opened)
            return true
        }
        try {
            if ((!vault && exists) || currentPassword !== undefined) {
                let key: CryptoKey | undefined
                if (useDevice) {
                    if (!trusted || vault) return false
                    try {
                        key = await deviceKey(scope, trusted, signal)
                    } catch {
                        if (!signal.aborted) {
                            setTrusted(readTrust(scope, trusted.salt))
                            setError('mfa.deviceFailed')
                        }
                        return false
                    }
                }
                const latest = await api.getMfaVault(undefined, signal)
                if (signal.aborted) return false
                if (latest.workspaceId !== workspaceId) {
                    lock('mfa.access')
                    return false
                }
                if (vault && latest.revision !== vault.revision) {
                    lock('mfa.conflict')
                    return false
                }
                try {
                    const current = readTrust(scope, latest.vault?.salt)
                    setTrusted(current)
                    if (useDevice && (!key || !current || current.wrapped !== trusted?.wrapped)) {
                        setError('mfa.changed')
                        return false
                    }
                    const opened = await openVault(latest, key && current
                        ? { key, salt: current.salt, workspaceId, revision: 0 }
                        : currentPassword ?? password ?? '')
                    if (signal.aborted) return false
                    if (!vault) return await finish(opened, signal)
                } catch {
                    setError(useDevice ? 'mfa.deviceFailed' : 'mfa.unlockFailed')
                    return false
                }
            }
            const { input, next } = await sealVault(workspaceId, vault, entries, password)
            if (signal.aborted) return false
            const saved = await api.putMfaVault(input, signal)
            if (signal.aborted) return false
            if (saved.workspaceId !== workspaceId || saved.revision !== next.revision) {
                lock('mfa.conflict')
                return false
            }
            if (currentPassword !== undefined) revoke()
            setExists(true)
            setOffline(false)
            return await finish(next, signal)
        } catch (err) {
            if (signal.aborted) return false
            if (err instanceof ApiError && err.status === 409) lock('mfa.conflict')
            else if (err instanceof ApiError && [401, 403].includes(err.status)) lock('mfa.access')
            else setError('mfa.saveFailed')
            return false
        } finally {
            saving.current = false
            setBusy(false)
        }
    }
    return { exists, vault, busy, error, setError, offline, submit, trusted, canTrust, revoke, notice }
}

export function useMfaAutoLock(lock: Lock, enabled: boolean) {
    const [hidden, setHidden] = useState(document.hidden)
    const manualLock = useCallback(() => lock(), [lock])
    useEffect(() => {
        if (!enabled) return
        setHidden(document.hidden)
        let deadline = Date.now() + (document.hidden ? 30_000 : 120_000)
        let timeout: number
        const arm = () => {
            window.clearTimeout(timeout)
            timeout = window.setTimeout(manualLock, Math.max(0, deadline - Date.now()))
        }
        const activity = () => {
            if (Date.now() >= deadline) return manualLock()
            if (!document.hidden) deadline = Date.now() + 120_000
            arm()
        }
        const visibility = () => {
            setHidden(document.hidden)
            if (document.hidden) deadline = Math.min(deadline, Date.now() + 30_000)
            activity()
        }
        arm()
        window.addEventListener('keydown', activity, true)
        window.addEventListener('pointerdown', activity, true)
        window.addEventListener('pagehide', manualLock)
        document.addEventListener('visibilitychange', visibility)
        return () => {
            window.clearTimeout(timeout)
            window.removeEventListener('keydown', activity, true)
            window.removeEventListener('pointerdown', activity, true)
            window.removeEventListener('pagehide', manualLock)
            document.removeEventListener('visibilitychange', visibility)
        }
    }, [manualLock, enabled])
    return hidden
}
