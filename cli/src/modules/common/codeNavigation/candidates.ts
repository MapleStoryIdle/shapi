import { spawn } from 'node:child_process'
import { getBinaryPath } from '../../ripgrep'

// File matches, not the first 100 matching lines. No user regex, options, or shell.
// Stop on an incomplete scan rather than treating an arbitrary first result as unique.
export function candidateFiles(root: string, name: string, timeout: number) {
    const args = ['--no-config', '--no-follow', '--threads=2', '--files-with-matches', '--null',
        '--glob', '*.java', '--glob', '!**/{.git,node_modules,target,dist,build}/**',
        '--fixed-strings', '-e', name, '--', '.']
    return new Promise<{ paths: string[]; incomplete: boolean }>(resolve => {
        const child = spawn(getBinaryPath(), args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
        let data = ''
        let incomplete = false
        const stop = () => {
            incomplete = true
            child.kill()
        }
        const timer = setTimeout(stop, timeout)
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
            if (incomplete) return
            if (data.length + chunk.length > 128 * 1024) stop()
            else data += chunk
        })
        child.on('error', () => { incomplete = true })
        child.on('close', code => {
            clearTimeout(timer)
            const paths = data.split('\0').slice(0, -1).map(path => path.replace(/^\.[\\/]/, '').replaceAll('\\', '/'))
            resolve({ paths, incomplete: incomplete || (code !== 0 && code !== 1) })
        })
    })
}
