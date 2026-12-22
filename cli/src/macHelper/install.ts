import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { configuration } from '@/configuration'
import { helperPaths, helperStatus, probeDesktop, run, stopHelper, vpnMenu } from './client'

const bundle = z.object({ native: z.boolean(), payload: z.string().min(1), vpn: z.string().min(1) })
const name = 'SHAPI Helper'
const identifier = (dir: string) => 'io.github.maplestoryidle.shapi.helper.h' + createHash('sha256').update(dir).digest('hex').slice(0, 16)
const flags = ['-Os', '-fobjc-arc', '-framework', 'Cocoa', '-framework', 'Security', '-framework', 'ApplicationServices']
async function owned(home: string, executable: string) {
    const { app, dir } = helperPaths(home)
    if (!existsSync(app)) return false
    const stat = await lstat(dir)
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || !(await lstat(app)).isDirectory())
        throw Error('Unsafe Helper installation')
    const plist = join(app, 'Contents/Info.plist')
    const field = async (key: string) => (await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trimEnd()
    if (await field('CFBundleIdentifier') !== identifier(await realpath(dir)) || await field('SHAPIRunner') !== await realpath(executable))
        throw Error('Helper belongs to another Runner installation')
    return true
}
export async function uninstallHelper(home: string, executable: string) {
    if (process.platform !== 'darwin' || !await owned(home, executable)) return
    await stopHelper(home)
    const { app, dir, ipc } = helperPaths(home)
    await rm(app, { recursive: true })
    for (const file of [ipc, join(dir, 'lock')]) await rm(file, { force: true })
    await rmdir(dir).catch((err: NodeJS.ErrnoException) => { if (err.code !== 'ENOTEMPTY') throw err })
}

async function install(update: boolean) {
    const home = configuration.happyHomeDir
    const runner = await realpath(process.execPath)
    if (basename(runner) !== 'shapi' || typeof __SHAPI_MAC_HELPER__ === 'undefined') throw Error('Use the installed macOS Runner')
    const { app, ipc, dir } = helperPaths(home)
    if (Buffer.byteLength(ipc) >= 104) throw Error('Helper socket path too long')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const parent = await lstat(dir)
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || parent.mode & 0o077) throw Error('Unsafe Helper directory')
    const existing = await owned(home, runner)
    if (existing && !update) {
        await run('/usr/bin/codesign', ['--verify', '--strict', app])
        return 'preserved'
    }
    const build = bundle.parse(JSON.parse(__SHAPI_MAC_HELPER__))
    const stage = await mkdtemp(join(dir, '.stage-'))
    const next = join(stage, name + '.app')
    const previous = join(stage, 'previous.app')
    const contents = join(next, 'Contents')
    const executable = join(contents, 'MacOS', name)
    let restore = false
    try {
        await mkdir(join(contents, 'MacOS'), { recursive: true })
        await mkdir(join(contents, 'Resources'))
        await writeFile(join(contents, 'Resources/vpn.applescript'), Buffer.from(build.vpn, 'base64'))
        if (build.native) await writeFile(executable, Buffer.from(build.payload, 'base64'), { mode: 0o755 })
        else {
            const source = join(stage, 'helper.m')
            await writeFile(source, Buffer.from(build.payload, 'base64'))
            await run('/usr/bin/clang', [...flags, source, '-o', executable], { timeout: 60000 })
        }
        const plist = join(contents, 'Info.plist')
        await writeFile(plist, JSON.stringify({
            CFBundleIdentifier: identifier(await realpath(dir)), CFBundleName: name, CFBundleExecutable: name,
            CFBundleVersion: '1', CFBundlePackageType: 'APPL', LSUIElement: true, SHAPIRunner: runner,
            NSAppleEventsUsageDescription: 'Read or switch the VPN menu only when requested in SHAPI.',
            NSDesktopFolderUsageDescription: 'Open desktop items requested from a SHAPI workspace.',
            NSDocumentsFolderUsageDescription: 'Open documents requested from a SHAPI workspace.',
            NSDownloadsFolderUsageDescription: 'Open downloads requested from a SHAPI workspace.'
        }))
        await run('/usr/bin/plutil', ['-convert', 'xml1', plist])
        const signer = process.env.SHAPI_MACOS_SIGN_IDENTITY || '-'
        await run('/usr/bin/codesign', ['--force', '--sign', signer, next], { timeout: 60000 })
        await run('/usr/bin/codesign', ['--verify', '--strict', next])
        if (existing) {
            const before = (await run('/usr/bin/codesign', ['-d', '-r-', app])).stderr
            const requirement = before.match(/^designated => (.+)$/m)?.[1]
            if (requirement) await run('/usr/bin/codesign', ['--verify', '-R', requirement, next])
            await stopHelper(home)
            await rename(app, previous)
            restore = true
        }
        await rename(next, app)
        restore = false
        return existing ? 'updated' : 'installed'
    } finally {
        if (restore) await rename(previous, app)
        await rm(stage, { recursive: true, force: true })
    }
}
export async function manageHelper(args: string[]) {
    if (process.platform !== 'darwin') throw Error('SHAPI Helper requires macOS')
    if (args.length === 1) {
        switch (args[0]) {
            case 'install': case 'update': return { helper: await install(args[0] === 'update') }
            case 'status': return helperStatus()
            case 'permissions': {
                const home = configuration.happyHomeDir
                if (!await owned(home, process.execPath)) throw Error('Install SHAPI Helper first')
                const { app } = helperPaths(home)
                await run('/usr/bin/codesign', ['--verify', '--strict', app])
                await run('/usr/bin/open', ['-R', app])
                await run('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'])
                return { app, message: 'Drag SHAPI Helper from Finder into Accessibility to enable VPN menu control.' }
            }
            case 'probe-desktop': await probeDesktop(); return { desktop: true }
            case 'probe-vpn': {
                const menu = await vpnMenu('')
                return { vpnMenu: menu !== 'busy' && !!menu, ...(await helperStatus()) }
            }
        }
    }
    throw Error('Usage: shapi runner helper install|update|status|permissions|probe-desktop|probe-vpn')
}
