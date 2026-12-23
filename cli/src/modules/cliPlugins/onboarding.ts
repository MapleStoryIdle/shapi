import { z } from 'zod'
import { manifestSchema, type Action } from './adapters'

const name = z.union([z.string(), z.object({ name: z.string() }).transform(v => v.name)])
const structured = z.object({
    commands: z.array(name).max(256).default([]),
    flags: z.array(name).max(256).default([])
})

function readHelp(output: string) {
    if (output.trimStart().startsWith('{')) return structured.parse(JSON.parse(output))
    const commands: string[] = []
    const flags: string[] = []
    let section = false
    for (const line of output.split(/\r?\n/)) {
        if (/^\s*(?:available )?(?:sub)?commands:\s*$/i.test(line)) {
            section = true
            continue
        }
        if (/^\S/.test(line) || /^[\w ]+:$/.test(line.trim())) section = false
        const command = section && /^\s+([a-z][a-z0-9-]*)(?:\s|$)/.exec(line)
        if (command) commands.push(command[1])
        const flag = /^\s*(?:-\w,\s*)?(--[a-z][a-z0-9-]*)(?:[\s=]|$)/.exec(line)
        if (flag) flags.push(flag[1])
    }
    return { commands, flags }
}

export function verifyAutoHelp(actions: Action[], output: string) {
    const info = readHelp(output)
    for (const action of actions) {
        if (action.argvPrefix.includes('--json') && !info.flags.includes('--json') || action.helpArgv.length === 1 && !info.commands.includes(action.id)
            || [...action.inputs, ...(action.fixedFlags ?? [])].some(i => !info.flags.includes(i.flag))) {
            throw Error('Incompatible help')
        }
    }
}

export function nativeManifest(pluginId: string, executable: string) {
    return manifestSchema.parse({
        schemaVersion: 1, pluginId, executable, adapter: 'native-argv-v1', versionArgv: [],
        actions: [{
            id: 'run', title: '原生参数直传', intents: [pluginId], risk: 'native',
            argvPrefix: [], helpArgv: [], inputs: [], result: { format: 'auto' }
        }]
    })
}
