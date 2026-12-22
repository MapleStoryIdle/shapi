import { useEffect, useRef, useState } from 'react'
import type { CredentialEntry, CredentialErrorCode, CredentialInput, CredentialResponse, DatabaseProject } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { sealCredential } from '@/lib/sealCredential'
import type { Label } from './DatabaseQuery'

export type DatabaseConnection = Extract<CredentialEntry, { kind: 'database' }>
type Snapshot = Extract<CredentialResponse, { ok: true }>
type Failure = CredentialErrorCode | 'load' | ''

export function projectError(error: Failure, l: Label) {
    switch (error) {
        case 'load': return l('获取授权失败，请刷新。', 'Grants unavailable. Refresh.')
        case 'credential_conflict': return l('别名或默认库冲突，或配置已变化。请刷新检查。', 'Duplicate alias, default or stale configuration. Refresh.')
        case 'credential_production': return l('请检查生产环境标记和默认库。', 'Check production and default settings.')
        default: return l('保存失败，请检查目录、别名、有效期和 Runner 连接。', 'Check folder, alias, expiry and Runner connection.')
    }
}

// Only load the Runner inventory when a project editor is open. Never merge a
// stale snapshot into another revision or retry a rejected grant automatically.
export function useDatabaseProjects(api: Pick<ApiClient, 'credentialAction'>, machineId?: string, onSaved?: () => void) {
    const [data, setData] = useState<Snapshot>()
    const [failed, setFailed] = useState<Failure>('')
    const [busy, setBusy] = useState(false)
    const [id, setId] = useState('')
    const [version, setVersion] = useState(0)
    const activeMachine = useRef<string | undefined>(undefined)
    function select(next: string) {
        setId(next)
        setFailed('')
    }
    useEffect(() => {
        activeMachine.current = machineId
        let ignore = false
        select('')
        setData(undefined)
        if (!machineId) return
        void api.credentialAction(machineId, { action: 'list' }).then(result => {
            if (ignore) return
            if (!result.ok) return setFailed('load')
            setData(result)
        }).catch(() => { if (!ignore) setFailed('load') })
        return () => { ignore = true; activeMachine.current = undefined }
    }, [api, machineId, version])

    async function saveConnection(input: Extract<CredentialInput, { kind: 'database' | 'rotate' | 'projects' }>) {
        if (!machineId || !data || busy) return false
        if (input.kind !== 'database' && (!id || input.id !== id)) return false
        setBusy(true)
        setFailed('')
        try {
            const action = await sealCredential(data.publicKey, data.revision, input)
            if (activeMachine.current !== machineId) return false
            const result = await api.credentialAction(machineId, action)
            if (activeMachine.current !== machineId) return false
            if (!result.ok) {
                setFailed(result.error)
                return false
            }
            setData(result)
            if (input.kind === 'database') {
                const prior = new Set(data.entries.map(e => e.id))
                const added = result.entries.find(e => !prior.has(e.id) && e.kind === 'database'
                    && e.alias === input.alias && e.env === input.env)
                setId(added?.id ?? '')
            }
            onSaved?.()
            return true
        } catch {
            setFailed('credential_invalid')
            return false
        } finally {
            setBusy(false)
        }
    }
    async function save(projects: DatabaseProject[]) {
        await saveConnection({ kind: 'projects', id, projects })
    }
    const entries = data?.entries.filter(e => e.kind === 'database')
    return { entries, revision: data?.revision, id, select, failed, busy, save, saveConnection, refresh: () => setVersion(v => v + 1) }
}
