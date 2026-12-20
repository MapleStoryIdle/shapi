// Production fixture only. No Hub, Runner, user profile, network, or real project files.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

const root = resolve('web')
const cycleTest = process.env.BENCH_CYCLES === '1'
const sizes = (process.env.BENCH_LINES ?? '300,1500,5000,10001').split(',').map(Number)
const runs = Number(process.env.BENCH_RUNS ?? 3)
if (![runs, ...sizes].every(Number.isSafeInteger) || runs < 1 || runs > 100 || sizes.some(n => n < 3 || n > 30000)) {
    throw new Error('Expected BENCH_RUNS=1..100 and comma-separated BENCH_LINES=3..30000')
}
const outDir = await mkdtemp(join(tmpdir(), 'viewer-perf-'))
const entry = 'e2e-fixtures/file-browser-fixture.html'

async function measure(browser: Browser, native: boolean, lines: number) {
    const type = native ? 'native-codex' : 'session'
    const page = await browser.newPage({
        viewport: native ? { width: 393, height: 780 } : { width: 1360, height: 850 },
        serviceWorkers: 'block', locale: 'en-US'
    })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const content = ['public class Order {', ...Array.from({ length: lines - 2 },
        (_, i) => '    public User find' + i + '(Long id) { return service.getUser(id); }'), '}'].join('\n')
    const calls: string[] = []
    try {
        const cdp = await page.context().newCDPSession(page)
        async function heap() {
            await cdp.send('HeapProfiler.collectGarbage')
            return (await cdp.send('Runtime.getHeapUsage')).usedSize
        }
        await page.addInitScript(() => localStorage.setItem('hapi-plugin-code-viewer-enabled', 'true'))
        await page.route('**/*', route => {
            const req = route.request()
            const url = new URL(req.url())
            const path = url.pathname
            if (url.host !== 'localhost:8174') return route.abort()
            if (path === '/' + entry || /^\/assets\/[\w.-]+$/.test(path)) return route.fulfill({ path: join(outDir, path) })
            if (!path.startsWith('/api/')) return route.abort()
            const action: unknown = req.method() === 'POST' ? req.postDataJSON().action : undefined
            if (typeof action === 'string') calls.push(action)
            return route.fulfill({ json: {
                success: true, sessions: [], stdout: '', isGitRepository: false,
                entries: [{ name: 'Order.java', type: 'file' }],
                content: action === 'read' ? content : undefined
            } })
        })
        await page.goto('http://localhost:8174/' + entry + '?viewer=' + type)
        await page.getByRole('button', { name: 'Code Viewer', exact: true }).click()
        const viewer = page.getByTestId('code-viewer')
        const target = viewer.locator('aside').getByText('Order.java')
        await target.waitFor()
        await page.waitForTimeout(500)
        const base = await heap()
        const result = await target.evaluate(async button => {
            if (!(button instanceof HTMLElement)) throw new Error('Not a file button')
            const tasks: number[] = []
            const observer = new PerformanceObserver(list => {
                for (const e of list.getEntries()) tasks.push(e.duration)
            })
            observer.observe({ type: 'longtask' })
            const start = performance.now()
            button.click()
            const frame = () => new Promise<void>(done => requestAnimationFrame(() => done()))
            const area = document.querySelector('.cv-source')!
            while (!area.querySelector('code,pre')) {
                if (performance.now() - start > 15000) throw new Error('Source not displayed')
                await frame()
            }
            await frame()
            await frame()
            const readableMs = Math.round(performance.now() - start)
            // Let deferred effects settle; don't include this delay in first readable time.
            await new Promise(done => setTimeout(done, 700))
            await frame()
            observer.disconnect()
            return {
                readableMs, elements: area.querySelectorAll('*').length,
                shown: area.querySelectorAll('[data-line]').length,
                color: Boolean(area.querySelector('code [style*="color"]')),
                longestMs: Math.round(Math.max(0, ...tasks))
            }
        })
        const retainedMiB = +(((await heap()) - base) / 1048576).toFixed(2)
        if (errors.length || calls.filter(a => a === 'read').length !== 1) throw new Error(JSON.stringify({ errors, calls }))
        const cycles: { round: number; heapMiB: number; nodes: number; listeners: number }[] = []
        if (cycleTest) {
            for (let round = 1; round <= 30; round++) {
                await viewer.getByRole('button', { name: 'Close', exact: true }).click()
                await viewer.waitFor({ state: 'detached' })
                if ([5, 15, 30].includes(round)) {
                    await page.waitForTimeout(300)
                    const heapMiB = +((await heap()) / 1048576).toFixed(2)
                    const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
                    cycles.push({ round, heapMiB, nodes, listeners: jsEventListeners })
                }
                if (round === 30) break
                await page.getByRole('button', { name: 'Code Viewer', exact: true }).click()
                await viewer.locator('.cv-source code').first().waitFor()
            }
            if (errors.length || calls.filter(a => a === 'read').length !== 30) throw new Error(JSON.stringify({ errors, calls }))
        }
        return { type, lines, ...result, retainedMiB, calls: cycleTest ? undefined : calls, cycles: cycleTest ? cycles : undefined }
    } finally {
        await page.context().close()
    }
}

try {
    await build({
        root, configFile: false, publicDir: false, plugins: [react()], logLevel: 'error',
        define: { __APP_VERSION__: JSON.stringify('perf') }, resolve: { alias: { '@': resolve(root, 'src') } },
        build: { outDir, rollupOptions: { input: resolve(root, entry) } }
    })
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    try {
        for (let i = 1; i <= runs; i++) {
            for (const lines of sizes) {
                for (const native of [false, true]) {
                    console.log(JSON.stringify({ browser: browser.version(), i, ...await measure(browser, native, lines) }))
                }
            }
        }
    } finally {
        await browser.close()
    }
} finally {
    await rm(outDir, { recursive: true, force: true })
}
