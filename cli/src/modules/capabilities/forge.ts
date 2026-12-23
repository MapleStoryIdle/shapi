import { AGENT_REQUEST_LIMIT } from '@hapi/protocol/schemas'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { repositoryIdentity } from '../projectMemory/context'
import { splitCapabilityLinks } from '../cliPlugins/capabilityIndex'

type Platform = 'github' | 'gitlab' | 'yunxiao' | 'cnb'
type Forge = { provider: Platform | 'unresolved'; repository?: string }

const run = promisify(execFile)
const pending = new Map<string, Promise<Forge | undefined>>()

// A remote is a routing hint, never an API URL, a credential or permission.
function gitPlatform(identity: string): Platform | undefined {
    const host = identity.split('/')[0].split(':')[0]
    if (host === 'github.com' || host === 'ssh.github.com') return 'github'
    if (host === 'cnb.cool') return 'cnb'
    if (host === 'codeup.aliyun.com' || host === 'codeup-ssh.aliyun.com') return 'yunxiao'
    if (host.startsWith('gitlab.')) return 'gitlab'
    return undefined
}

async function readRemote(cwd: string): Promise<Forge | undefined> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
    const { stdout } = await run('git', ['config', '--local', '--no-includes', '--null', '--get-regexp', '^remote\\..*\\.url$'],
        { cwd, env, timeout: 1000, maxBuffer: 16384, encoding: 'utf8' })
    const rows = stdout.split('\0').filter(Boolean)
    const origin = rows.filter(row => row.startsWith('remote.origin.url\n'))
    const candidates = origin.length ? origin : rows
    if (candidates.length !== 1) return { provider: 'unresolved' }
    const repository = repositoryIdentity(candidates[0].slice(candidates[0].indexOf('\n') + 1))
    const provider = repository && gitPlatform(repository)
    return provider && repository ? { provider, repository } : { provider: 'unresolved' }
}

function repositoryWords(text: string) {
    return /合并请求|合并(?:一下)?(?:代码|分支)|拉取请求|流水线|构建(?:记录|状态|失败)|远程仓库|远程分支|云原生构建|云效|\b(?:prs?|mrs?|pull requests?|merge requests?|ci|pipelines?|issues?|cnb|github|gh|gitlab|yunxiao|codeup)\b/i.test(text)
}

export function repositoryTask(input: string) {
    const { text, repositoryHosts } = splitCapabilityLinks(input)
    return repositoryWords(text) || [...repositoryHosts].some(host => gitPlatform(host) !== undefined)
}

export function forgeHint(input: string, cwd: string): Forge | undefined | Promise<Forge | undefined> {
    const { text, repositoryHosts } = splitCapabilityLinks(input)
    const explicit = new Set([...repositoryHosts].map(gitPlatform).filter(platform => platform !== undefined))
    if (/\bgithub\b|\bgh\b/i.test(text)) explicit.add('github')
    if (/\bgitlab\b/i.test(text)) explicit.add('gitlab')
    if (/云效|\b(?:yunxiao|codeup)\b/i.test(text)) explicit.add('yunxiao')
    if (/\bcnb\b|云原生构建/i.test(text)) explicit.add('cnb')
    if (explicit.size) return { provider: explicit.size === 1 ? [...explicit][0] : 'unresolved' }
    if (!repositoryWords(text)) return
    // One local read per concurrent checkout; don't cache hints after a remote change.
    const active = pending.get(cwd)
    if (active) return active
    if (pending.size >= AGENT_REQUEST_LIMIT) return
    const task = readRemote(cwd).catch(() => undefined).finally(() => pending.delete(cwd))
    pending.set(cwd, task)
    return task
}
