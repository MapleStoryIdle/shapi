import { runHappyMcpStdioBridge } from '@/codex/happyMcpStdioBridge'
import { configuration } from '@/configuration'
import { getInvokedCwd } from '@/utils/invokedCwd'
import { issueGrant, loadEndpoint, revokeGrant } from '@/modules/capabilities/grants'
import type { CommandDefinition } from './types'

const usage = `shapi mcp grant [--database] [--memory]
shapi mcp revoke
shapi mcp memory  (memory-only stdio for a granted native client)
Paired SHAPI sessions use Runner MCP settings for databases; no project command is required.
Run in the project directory for memory or an explicit external MCP client token.
One explicit grant per directory, replaced on renewal. Memory access expires after 30 days.
Revoke removes the explicit token, not the Runner's database tools.
Use the token file as a Bearer secret. Never commit it or paste its contents into chat.`

export const mcpCommand: CommandDefinition = {
    name: 'mcp',
    requiresRuntimeAssets: false,
    run: async ({ commandArgs }) => {
        const [action, ...flags] = commandArgs
        if (action === 'memory' && !flags.length) {
            const { runNativeMemory } = await import('../modules/capabilities/bridge')
            return runNativeMemory(getInvokedCwd())
        }
        if (action === '--help') return console.log(usage)
        if (action !== 'grant' && action !== 'revoke') return runHappyMcpStdioBridge(commandArgs)
        const database = flags.includes('--database')
        const memory = flags.includes('--memory')
        if (action === 'grant' ? (!database && !memory
            || flags.some(flag => !['--database', '--memory'].includes(flag))) : flags.length > 0) {
            process.exitCode = 2
            return console.error(usage)
        }
        try {
            const home = configuration.happyHomeDir
            const current = await loadEndpoint(home)
            const cwd = getInvokedCwd()
            if (action === 'revoke') {
                await revokeGrant(home, current, cwd)
                return console.log('Project grant revoked.')
            }
            const { tokenFile, expires, memoryExpires } = await issueGrant(home, current, cwd, { database, production: false, memory })
            console.log(JSON.stringify({
                url: 'http://127.0.0.1:' + current.port + '/mcp', tokenFile,
                expiresAt: expires === null ? null : new Date(expires),
                memoryExpiresAt: memoryExpires === undefined ? undefined : new Date(memoryExpires)
            }))
        } catch {
            process.exitCode = 1
            console.error('Project grant unavailable. Check Runner status and project directory.')
        }
    }
}
