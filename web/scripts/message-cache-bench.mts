// Isolated Chromium heap comparison. No Hub, login, real messages or network.
import { chromium } from 'playwright'
import { resolve } from 'node:path'
import { build } from 'vite'

const root = resolve('web')
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
try {
    for (const baseline of [true, false]) {
        const result = await build({
            root, configFile: false, publicDir: false, logLevel: 'error',
            resolve: { alias: { '@': resolve(root, 'src') } },
            plugins: [{
                name: 'message-cache-fixture',
                resolveId: id => id === resolve(root, 'fixture') ? '\0fixture' : null,
                load: id => id === '\0fixture' ? `
                    import { ingestIncomingMessages, subscribeMessageWindow, RETAINED_MESSAGE_WINDOW_COUNT } from '@/lib/message-window-store'
                    window.limit = RETAINED_MESSAGE_WINDOW_COUNT
                    window.fill = () => {
                        for (let i = 0; i < 16; i++) {
                            const id = 'session-' + i
                            const release = subscribeMessageWindow(id, () => {})
                            ingestIncomingMessages(id, Array.from({ length: 300 }, (_, j) => ({
                                id: id + '-' + j, seq: j + 1, localId: null, createdAt: j, invokedAt: j,
                                content: { role: 'agent', content: { type: 'codex', data: {
                                    type: 'message', message: Array.from({length: 256}, (_, k) => String((i * 300 + j) * 256 + k)).join(',')
                                } } }
                            })))
                            release()
                        }
                    }
                ` : null,
                transform(source, id) {
                    if (baseline && id.endsWith('/message-window-store.ts')) {
                        return source.replace(/RETAINED_MESSAGE_WINDOW_COUNT = \d+/, 'RETAINED_MESSAGE_WINDOW_COUNT = 12')
                    }
                }
            }],
            build: { write: false, lib: { entry: 'fixture', formats: ['iife'], name: 'cacheTest' } }
        })
        if (!Array.isArray(result) || !result[0]?.output[0]) throw new Error('Missing fixture')
        const code = result[0].output[0].code
        const page = await browser.newPage({ serviceWorkers: 'block' })
        await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
        await page.goto('http://localhost:8174/')
        await page.addScriptTag({ content: code })
        const cdp = await page.context().newCDPSession(page)
        async function heap() {
            await cdp.send('HeapProfiler.collectGarbage')
            return (await cdp.send('Runtime.getHeapUsage')).usedSize
        }
        const base = await heap()
        const limit = await page.evaluate(() => {
            const fixture = window as Window & { fill(): void; limit: number }
            fixture.fill()
            return fixture.limit
        })
        // Let the store finish its 750ms quiet-period persistence and eviction.
        await page.waitForTimeout(1500)
        console.log({ limit, retainedMiB: +(((await heap()) - base) / 1048576).toFixed(2) })
        await page.context().close()
    }
} finally {
    await browser.close()
}
