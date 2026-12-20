// Synthetic, disposable project. This measures the Runner handler, not browser or network latency.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { browseSessionFiles } from '../src/modules/common/sessionFileBrowser'

const files = Number(process.env.BENCH_FILES ?? 5000)
const runs = Number(process.env.BENCH_RUNS ?? 30)
if (![files, runs].every(Number.isInteger) || files < 3 || files > 20000 || runs < 1 || runs > 100) {
    throw new Error('Expected BENCH_FILES=3..20000, BENCH_RUNS=1..100')
}
const root = await mkdtemp(join(tmpdir(), 'navigation-perf-'))
const code = 'package app; class Controller { Users service; void run() { service.get(1L); } }'
const path = 'Controller.java'
const mib = (n: number) => +(n / 1048576).toFixed(2)
try {
    await writeFile(join(root, path), code)
    await writeFile(join(root, 'Users.java'), 'package app; interface Users { User get(Long id); }')
    await writeFile(join(root, 'Database.java'), 'package app; class Database implements Users { public User get(Long id) { return null; } }')
    for (let i = 0; i < files - 3; i += 100) {
        const dir = join(root, String(i))
        await mkdir(dir)
        await Promise.all(Array.from({ length: Math.min(100, files - 3 - i) }, (_, j) =>
            writeFile(join(dir, 'Other' + j + '.java'), 'class Other' + j + ' {\n' + '    // Unrelated source file and documentation.\n'.repeat(215) + '}')))
    }
    const sourceVersion = (await browseSessionFiles(root, { action: 'read', path })).version
    Bun.gc(true)
    const base = process.memoryUsage.rss()
    const baseHeap = process.memoryUsage().heapUsed
    const sample = (stage: string) => {
        const { heapUsed, rss } = process.memoryUsage()
        console.log(JSON.stringify({ stage, rssDeltaMiB: mib(rss - base), heapDeltaMiB: mib(heapUsed - baseHeap) }))
    }
    let peak = base
    const cpu = process.cpuUsage()
    const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()) }, 50)
    try {
        if (process.env.BENCH_PROFILE === '1') {
            await import('../src/modules/common/codeNavigation')
            Bun.gc(true)
            sample('modules')
        }
        for (const mode of ['definition', 'implementation']) {
            const samples: number[] = []
            for (let i = 0; i <= runs; i++) {
                const start = performance.now()
                const { navigation } = await browseSessionFiles(root, {
                    action: 'navigate', path, column: code.indexOf('get('), line: 1, name: 'get', sourceVersion, mode
                })
                samples.push(performance.now() - start)
                if (process.env.BENCH_PROFILE === '1' && [0, 5, 15, 30, 60, 100].includes(i)) {
                    peak = Math.max(peak, process.memoryUsage.rss())
                    Bun.gc(true)
                    sample(mode + '-' + (i + 1))
                }
                const expected = mode === 'definition' ? 'Users.java' : 'Database.java'
                if (navigation?.resolution !== 'exact' || navigation.targets[0]?.path !== expected) {
                    throw new Error('Incorrect navigation result: ' + JSON.stringify(navigation))
                }
            }
            const firstMs = Math.round(samples.shift()!)
            samples.sort((a, b) => a - b)
            const quantile = (q: number) => Math.round(samples[Math.ceil(runs * q) - 1])
            console.log(JSON.stringify({ files, runs, mode, firstMs, medianMs: quantile(0.5), p95Ms: quantile(0.95), maxMs: quantile(1) }))
        }
        const used = process.cpuUsage(cpu)
        peak = Math.max(peak, process.memoryUsage.rss())
        Bun.gc(true)
        const after = process.memoryUsage.rss()
        if (process.env.BENCH_IDLE === '1') await Bun.sleep(60000)
        if (process.env.BENCH_PROFILE === '1') sample('idle')
        console.log(JSON.stringify({ runnerCpuMs: (used.user + used.system) / 1000,
            runnerPeakDeltaMiB: mib(peak - base), runnerAfterGcDeltaMiB: mib(after - base),
            after60sMiB: process.env.BENCH_IDLE === '1' ? mib(process.memoryUsage.rss() - base) : undefined }))
    } finally {
        clearInterval(sampler)
    }
} finally {
    await rm(root, { recursive: true, force: true })
}
