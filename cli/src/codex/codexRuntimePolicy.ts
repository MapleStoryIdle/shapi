import { execFile } from 'node:child_process'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
    CodexCliVersionSchema, CodexRuntimePolicySchema, CodexRuntimeRequestSchema,
    type CodexRuntimePolicy, type CodexRuntimeRequest
} from '@hapi/protocol/schemas'
import { resolveCodexCommand } from './utils/codexExecutable'

const exec = promisify(execFile)
const CHECK_INTERVAL = 60_000

export function parseRunningCodexVersion(userAgent: string | undefined): string | null {
    // The client version also appears at the end of userAgent; only the leading
    // product token contains the running app-server's own build.
    // A Runner started in the desktop app inherits its product label,
    // even when the underlying executable is the standalone Codex CLI.
    const version = userAgent?.match(/^(?:hapi-codex-client|codex(?:-cli)?|Codex Desktop)\/([^\s]+)/)?.[1]
    return CodexCliVersionSchema.safeParse(version).data ?? null
}

export async function installedCodexVersion(): Promise<string | null> {
    const { command, args } = resolveCodexCommand()
    try {
        const { stdout } = await exec(command, [...args, '--version'], {
            cwd: homedir(), timeout: 5000, maxBuffer: 4096, windowsHide: true, killSignal: 'SIGKILL'
        })
        return CodexCliVersionSchema.safeParse(stdout.trim().match(/^codex(?:-cli)?\s+(\S+)$/i)?.[1]).data ?? null
    } catch {
        return null
    }
}

function policyPath(home: string): string {
    return join(home, 'codex-runtime.json')
}

export async function readCodexPolicy(home: string, machineId: string): Promise<CodexRuntimePolicy | null> {
    try {
        const value = CodexRuntimePolicySchema.parse(JSON.parse(await readFile(policyPath(home), 'utf8')))
        return value.machineId === machineId ? value : null
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
    }
}

// Only the Runner writes this file. All of its long-lived session children
// share one cheap version probe, even while the web application is closed.
export class CodexRuntimeManager {
    private inflight: Promise<CodexRuntimePolicy> | null = null
    private checkedAt = 0

    constructor(private readonly home: string, private readonly machineId: string,
        private readonly probe = installedCodexVersion) {}

    tick(): void {
        if (this.inflight || Date.now() - this.checkedAt < CHECK_INTERVAL) return
        this.checkedAt = Date.now()
        void this.request({ action: 'status' }).catch(() => { /* Never interrupt Runner heartbeats. */ })
    }

    async request(input: unknown): Promise<CodexRuntimePolicy> {
        const request = CodexRuntimeRequestSchema.parse(input)
        if (this.inflight) {
            if (request.action === 'status') return this.inflight
            throw new Error('Codex runtime check in progress; retry shortly')
        }
        this.inflight = this.update(request)
        try {
            return await this.inflight
        } finally {
            this.inflight = null
        }
    }

    private async update(request: CodexRuntimeRequest): Promise<CodexRuntimePolicy> {
        const previous = await readCodexPolicy(this.home, this.machineId)
        if (request.action === 'status' && previous && Date.now() - previous.checkedAt < 10_000) return previous
        const installed = await this.probe()
        const checkedAt = Date.now()
        const manual = request.action === 'switch' && installed !== null
        const policy = CodexRuntimePolicySchema.parse({
            machineId: this.machineId, checkedAt, installed,
            automatic: request.action === 'automatic' ? request.enabled : previous?.automatic ?? true,
            requestedAt: manual ? checkedAt : previous?.requestedAt ?? 0,
            requestedVersion: manual ? installed : previous?.requestedVersion ?? null
        })
        const path = policyPath(this.home)
        const temp = path + '.' + process.pid + '.tmp'
        try {
            await writeFile(temp, JSON.stringify(policy), { mode: 0o600 })
            await rename(temp, path)
        } finally {
            await rm(temp, { force: true })
        }
        return policy
    }
}
