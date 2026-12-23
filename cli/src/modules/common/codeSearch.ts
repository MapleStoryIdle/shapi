import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { CodeSearchHit, SessionFileBrowserRequest, SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import { getBinaryPath } from '../ripgrep'

type Search = Extract<SessionFileBrowserRequest, { action: 'search' }>

// No user-supplied options, glob expressions, cwd, config or external preprocessors.
export function searchCode(root: string, search: Search): Promise<SessionFileBrowserResponse> {
    const files = search.mode === 'file'
    const args = ['--no-config', '--no-follow', '--color=never', '--threads=2', '--glob', '!**/{.git,node_modules,target,dist,build}/**']
    if (files) {
        args.push('--files')
    } else {
        args.push('--null', '--line-number', '--with-filename', '--no-heading', '--fixed-strings',
            '--max-filesize=2M', '--max-columns=500', search.matchCase ? '--case-sensitive' : '--ignore-case')
        if (search.word) args.push('--word-regexp')
        args.push('-e', search.query)
    }
    args.push('--', '.')
    const normalize = (s: string) => search.matchCase ? s : s.toLowerCase()
    const needle = normalize(search.query)
    return new Promise(resolve => {
        const child = spawn(getBinaryPath(), args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
        const hits: CodeSearchHit[] = []
        const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })
        let truncated = false
        const stop = () => {
            truncated = true
            reader.close()
            child.kill()
        }
        const timer = setTimeout(stop, 3000)
        reader.on('line', row => {
            if (truncated) return
            const match = files ? null : /^([^\0]+)\0(\d+):(.*)$/.exec(row)
            if (!files && !match) return
            const path = (match?.[1] ?? row).replace(/^\.\//, '')
            if (!path || path.length > 4096 || (files && !normalize(path).includes(needle))) return
            if (hits.length >= 100) return stop()
            hits.push(match ? { path, line: Number(match[2]), text: match[3].trim().slice(0, 500) } : { path })
        })
        child.on('error', () => {
            clearTimeout(timer)
            resolve({ success: false, error: 'Search unavailable' })
        })
        child.on('close', code => {
            clearTimeout(timer)
            resolve(truncated || code === 0 || code === 1 || hits.length
                ? { success: true, hits, truncated }
                : { success: false, error: 'Search unavailable' })
        })
    })
}
