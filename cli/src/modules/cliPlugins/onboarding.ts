import { z } from 'zod'
import { manifestSchema, type Action } from './adapters'
import { execute } from './process'
import { ApprovalError } from './approval'

// A program cannot provide argv, credential references, environment, or prose for the Agent.
const commands = {
    status: '查询状态', list: '列出条目', info: '查看信息',
    show: '查看详情', search: '搜索条目', describe: '查看描述'
}
export const allowedCommands = Object.keys(commands)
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

// Only after owner approval. One root help call and at most one command help fallback.
export async function inferManifest(pluginId: string, source: string, path: string, signal: AbortSignal) {
    const root = readHelp(await execute(path, ['--help'], signal, 2000))
    const available = Object.entries(commands).filter(([id]) => root.commands.includes(id))
    if (!available.length) throw new ApprovalError('MANIFEST_REQUIRED', 'Manifest required')
    const global = root.flags.includes('--json')
    const flags = global ? root.flags : readHelp(await execute(path, [available[0][0], '--help'], signal, 2000)).flags
    const json = flags.includes('--json')
    const actions = (global ? available : available.slice(0, 1)).map(([id, label]) => ({
        id, title: pluginId + ' ' + label, intents: [label], risk: 'read',
        argvPrefix: json ? [id, '--json'] : [id], helpArgv: global ? ['--help'] : [id, '--help'],
        inputs: ['query', 'name', 'id', 'limit'].filter(key => flags.includes('--' + key)).map(name => ({
            name, flag: '--' + name, required: false,
            ...(name === 'limit' ? { type: 'integer' } : { type: 'text' })
        })),
        result: { format: 'auto', auto: true }
    }))
    return manifestSchema.parse({
        schemaVersion: 1, pluginId, executable: source, adapter: 'typed-flags-v1', versionArgv: ['--version'], actions
    })
}

// Owner-only choice. No executable-generated command or argument is used to create this grant.
export function nativeManifest(pluginId: string, executable: string) {
    return manifestSchema.parse({
        schemaVersion: 1, pluginId, executable, adapter: 'native-argv-v1', versionArgv: [],
        actions: [{
            id: 'run', title: '原生参数直传', intents: [pluginId], risk: 'native',
            argvPrefix: [], helpArgv: [], inputs: [], result: { format: 'auto' }
        }]
    })
}
