import type { CommandDefinition } from './commands/types'
import { normalizeColorEnvironment } from './agent/terminalColorEnv'

process.env.DEV = 'false'
normalizeColorEnvironment()

const { getCliArgs } = await import('./utils/cliArgs')

// Every managed thread launches its own stdio bridge. Don't initialize the
// daemon, other agents or their command modules in those short-lived clients.
async function resolveEntry(name: string | undefined) {
    let command: CommandDefinition
    switch (name) {
        case 'mcp': command = (await import('./commands/mcp')).mcpCommand; break
        case 'codex': command = (await import('./commands/codex')).codexCommand; break
        case 'runner': command = (await import('./commands/runner')).runnerCommand; break
        default: return (await import('./commands/runnerRegistry')).resolveRunnerCommand
    }
    return (args: string[]) => ({
        command, context: { args, subcommand: name, commandArgs: args.slice(1) }
    })
}

const [{ runCliCore }, resolveCommand, { RUNNER_VERSION }] = await Promise.all([
    import('./commands/runCliCore'),
    resolveEntry(getCliArgs()[0]),
    import('./runnerVersion')
])

await runCliCore(resolveCommand, RUNNER_VERSION)
