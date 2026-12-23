import { randomUUID } from 'node:crypto'
import { isProductionCredential, type CredentialAction } from '@hapi/protocol/schemas'
import { createSealingKeys, openEnvelope } from '../credentials/storage'
import type { DatabaseConnection } from '../database'
import type { Grant } from './grants'

type Envelope = Extract<CredentialAction, { action: 'save' }>
type Binding = { key: string; expires: number }
type Connection = Binding & { connection: DatabaseConnection; target: { alias: string; env: string } }
const ticketLifetime = 10 * 60_000
const idleLifetime = 30 * 60_000

// Ephemeral keys and unique authenticated ticket IDs keep these envelopes
// unusable as vault saves, even after a restart or under another session.
export function temporaryDatabases(online: () => boolean) {
    const tickets = new Map<string, Binding & { envelope?: Envelope }>()
    const connections = new Map<string, Connection>()
    let keys: ReturnType<typeof createSealingKeys> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    // One wakeup for the nearest deadline. No timer or private key while idle.
    function sweep() {
        clearTimeout(timer)
        const now = Date.now()
        let next = Infinity
        for (const items of [tickets, connections]) {
            for (const [id, item] of items) {
                if (item.expires <= now) items.delete(id)
                else next = Math.min(next, item.expires)
            }
        }
        if (!tickets.size) keys = undefined
        if (next !== Infinity) {
            timer = setTimeout(sweep, next - now)
            timer.unref?.()
        }
    }

    function allowed(grant: Grant, binding?: Binding) {
        return online() && grant.database && grant.sessionId && !grant.local && !grant.production
            && binding?.key === grant.key && binding.expires > Date.now()
    }

    function lookup(grant: Grant, id: string) {
        const item = connections.get(id)
        return allowed(grant, item) ? item : undefined
    }

    return {
        async prepare(key: string) {
            if (!online() || tickets.size >= 32) return
            const ticket = randomUUID()
            tickets.set(ticket, { key, expires: Date.now() + ticketLifetime })
            sweep()
            const pair = await (keys ??= createSealingKeys()).catch(() => undefined)
            if (!pair || !online() || !tickets.has(ticket)) {
                tickets.delete(ticket)
                sweep()
                return
            }
            return { ticket, publicKey: pair.publicKey }
        },
        stage(key: string, ticket: string, envelope: Envelope) {
            const item = tickets.get(ticket)
            if (!online() || !item || item.key !== key || item.expires <= Date.now() || item.envelope) return
            item.envelope = envelope
            return ticket
        },
        async connect(grant: Grant, ticket: string) {
            const item = tickets.get(ticket)
            if (!item?.envelope || !allowed(grant, item) || !keys) return
            const pair = await keys
            if (!allowed(grant, item) || !tickets.delete(ticket)) return
            try {
                if (connections.size >= 16) return
                const input = openEnvelope(pair.privateKey, item.envelope, 'shapi-temp-db-v1:' + ticket)
                if (input.kind !== 'database' || input.production || input.projects.length
                    || isProductionCredential(input.env, input.alias) || isProductionCredential(input.host, input.database)) return
                const { driver, host, port, database, username, password, tls, alias, env } = input
                const connectionId = 'temp:' + randomUUID()
                connections.set(connectionId, {
                    key: grant.key, expires: Date.now() + idleLifetime, target: { alias, env },
                    connection: { driver, host, port, database, username, password, tls }
                })
                return { connectionId, idleTimeoutSeconds: idleLifetime / 1000 }
            } catch {
                return
            } finally {
                sweep()
            }
        },
        lookup,
        touch(grant: Grant, id: string) {
            const item = lookup(grant, id)
            if (item) item.expires = Date.now() + idleLifetime
            return item
        },
        disconnect(grant: Grant, id: string) {
            if (!lookup(grant, id)) return false
            connections.delete(id)
            sweep()
            return true
        },
        clear() {
            tickets.clear()
            connections.clear()
            sweep()
        }
    }
}
