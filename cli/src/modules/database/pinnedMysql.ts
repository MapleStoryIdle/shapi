import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { connect, createServer, isIP, type Socket } from 'node:net'
import { join } from 'node:path'
import { connect as encrypt } from 'node:tls'
import type { DatabaseConnection } from './index'

const sslFlag = 0x800

async function read(socket: Socket, size: number): Promise<Buffer> {
    while (true) {
        const chunk: Buffer | null = socket.read(size)
        if (chunk) return chunk
        if (socket.destroyed || socket.readableEnded) throw Error('Connection closed')
        await once(socket, 'readable')
    }
}

async function packet(socket: Socket) {
    const header = await read(socket, 4)
    const size = header.readUIntLE(0, 3)
    if (!size || size > 65536) throw Error('Unexpected handshake length')
    return Buffer.concat([header, await read(socket, size)])
}

// Bun.SQL does not expose the peer cert. Terminate its local handshake on a
// private Unix socket, never a TCP listener. Only the SSLRequest precedes TLS.
async function relay(client: Socket, remote: Socket, db: DatabaseConnection, pin: string) {
    const greeting = await packet(remote)
    const versionEnd = greeting.indexOf(0, 5)
    if (greeting[3] !== 0 || greeting[4] !== 10 || versionEnd < 6 ||
        !(greeting.readUInt16LE(versionEnd + 14) & sslFlag)) throw Error('MySQL TLS required')
    client.write(greeting)
    const login = await packet(client)
    if (login[3] !== 1 || login.length <= 36 || remote.readableLength) throw Error('Invalid handshake')
    login.writeUInt32LE((login.readUInt32LE(4) | sslFlag) >>> 0, 4)
    const request = Buffer.alloc(36)
    login.copy(request, 0, 0, 13) // capabilities, packet size, charset; no user data
    request.writeUIntLE(32, 0, 3)
    await new Promise<void>((ok, fail) => remote.write(request, err => err ? fail(err) : ok()))

    // Authenticate the exact leaf instead of a CA/hostname. A probe on a
    // separate connection would permit a certificate change before login.
    const secure = encrypt({ socket: remote, minVersion: 'TLSv1.2', rejectUnauthorized: false,
        ...(isIP(db.host) ? {} : { servername: db.host }) })
    secure.on('error', () => client.destroy())
    client.once('close', () => secure.destroy())
    secure.once('close', () => client.destroy())
    await once(secure, 'secureConnect')
    const peer = secure.getPeerCertificate()
    const now = Date.now()
    if (!(Date.parse(peer.valid_from) <= now && now < Date.parse(peer.valid_to)) ||
        createHash('sha256').update(peer.raw).digest('hex') !== pin) throw Error('Pin mismatch')

    // SSLRequest consumes one packet ID; after authentication each command
    // starts at zero. Never parse or buffer query results here.
    login[3]++
    secure.write(login)
    for (let step = 0; step < 12; step++) {
        let reply = await packet(secure)
        const seq = reply[3] - 1
        if (reply.length === 6 && reply[4] === 1 && reply[5] === 4) {
            // caching_sha2_password full auth: Bun would ask for RSA on its
            // local socket, but MySQL expects the password inside pinned TLS.
            const auth = Buffer.alloc(Buffer.byteLength(db.password) + 5)
            auth.writeUIntLE(auth.length - 4, 0, 3)
            auth[3] = reply[3] + 1
            auth.write(db.password, 4)
            secure.write(auth, () => auth.fill(0))
            reply = await packet(secure)
            if (reply[4] !== 0 && reply[4] !== 255) throw Error('Unexpected full auth result')
        }
        reply[3] = seq
        client.write(reply)
        if (reply[4] === 0 || reply[4] === 255) {
            client.pipe(secure).pipe(client)
            return
        }
        if (reply[4] === 1 && reply[5] === 3) continue // cached authentication
        const answer = await packet(client)
        answer[3]++
        secure.write(answer)
    }
    throw Error('Excessive authentication exchanges')
}

export async function pinnedSocket(db: DatabaseConnection, pin: string) {
    if (process.platform === 'win32' || !/^[a-f0-9]{64}$/.test(pin)) throw Error('Unsupported pin')
    const dir = await mkdtemp('/tmp/shapi-db-')
    const path = join(dir, 's')
    let client: Socket | undefined
    const server = createServer(socket => {
        if (client) { socket.destroy(); return }
        client = socket
        server.close()
        const remote = connect(db.port, db.host)
        const stop = () => { socket.destroy(); remote.destroy() }
        socket.on('error', stop)
        socket.once('close', () => remote.destroy())
        remote.on('error', stop)
        remote.once('close', () => socket.destroy())
        void relay(socket, remote, db, pin).catch(stop)
    })
    async function close() {
        client?.destroy()
        if (server.listening) server.close()
        await rm(dir, { force: true, recursive: true })
    }
    try {
        server.listen(path)
        await once(server, 'listening')
        return { path, close }
    } catch (error) {
        await close()
        throw error
    }
}
