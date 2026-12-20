import { defineConfig, normalizePath } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { shareTargetPathnameFromBase } from './src/lib/sharePath'

const base = process.env.VITE_BASE_URL || '/'
const shareAction = shareTargetPathnameFromBase(base)
const hubTarget = process.env.VITE_HUB_PROXY || 'http://127.0.0.1:3006'
const appVersion = readAppVersion()
const localesPath = `${normalizePath(resolve(__dirname, 'src/lib/locales'))}/`
const protocolSchemas = normalizePath(resolve(__dirname, '../shared/src/schemas.ts'))

function readAppVersion(): string {
    const buildInfoPath = resolve(__dirname, '../shared/src/buildInfo.ts')
    const buildInfo = readFileSync(buildInfoPath, 'utf8')
    const match = buildInfo.match(/export const APP_VERSION = ['"]([^'"]+)['"]/)

    if (!match) {
        throw new Error(`Could not read APP_VERSION from ${buildInfoPath}`)
    }

    return match[1]
}

function getVendorChunkName(id: string): string | undefined {
    if (!id.includes('/node_modules/')) {
        return undefined
    }

    if (
        id.includes('/node_modules/react/')
        || id.includes('/node_modules/react-dom/')
        || id.includes('/node_modules/scheduler/')
        || id.includes('/node_modules/@assistant-ui/')
        || id.includes('/node_modules/remark-gfm/')
        || id.includes('/node_modules/hast-util-to-jsx-runtime/')
        || id.includes('/node_modules/@radix-ui/')
        || id.includes('/node_modules/aria-hidden/')
        || id.includes('/node_modules/react-remove-scroll')
        || id.includes('/node_modules/react-style-singleton/')
        || id.includes('/node_modules/use-callback-ref/')
        || id.includes('/node_modules/use-sidecar/')
    ) {
        return 'vendor-react-ui'
    }

    // Keep the app entry below Workbox's per-file limit while retaining offline navigation.
    if (id.includes('/node_modules/@tanstack/')) {
        return 'vendor-tanstack'
    }

    if (id.includes('/node_modules/lucide-react/')) {
        return 'vendor-icons'
    }

    if (id.includes('/node_modules/zod/')) {
        return 'vendor-zod'
    }

    if (id.includes('/node_modules/@xterm/')) {
        return 'vendor-terminal'
    }

    if (id.includes('/node_modules/@elevenlabs/react/')) {
        return 'vendor-voice'
    }

    return undefined
}

export default defineConfig({
    define: {
        __APP_VERSION__: JSON.stringify(appVersion),
    },
    server: {
        host: true,
        proxy: {
            '/api': {
                target: hubTarget,
                changeOrigin: true
            },
            '/socket.io': {
                target: hubTarget,
                ws: true
            },
            // Preserve the browser Host header: path previews are served by
            // the configured public Hub origin, not a separate preview host.
            '/preview': {
                target: hubTarget,
                ws: true,
                changeOrigin: false
            }
        }
    },
    plugins: [
        react(),
        VitePWA({
            // User-controlled reload avoids mid-session surprise reloads (autoUpdate reloads all tabs).
            registerType: 'prompt',
            includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'mask-icon.svg'],
            strategies: 'injectManifest',
            srcDir: 'src',
            filename: 'sw.ts',
            manifest: {
                name: 'SHAPI',
                short_name: 'SHAPI',
                description: 'AI-powered development assistant',
                theme_color: '#ffffff',
                background_color: '#ffffff',
                display: 'standalone',
                orientation: 'portrait',
                scope: base,
                start_url: base,
                icons: [
                    {
                        src: 'pwa-64x64.png',
                        sizes: '64x64',
                        type: 'image/png',
                        purpose: 'any'
                    },
                    {
                        src: 'pwa-192x192.png',
                        sizes: '192x192',
                        type: 'image/png',
                        purpose: 'any'
                    },
                    {
                        src: 'pwa-512x512.png',
                        sizes: '512x512',
                        type: 'image/png',
                        purpose: 'any'
                    }
                ],
                // Web Share Target — Android Chrome routes POSTs to /share
                // when the user picks SHAPI in the system share sheet. The
                // service worker (`web/src/sw.ts`) intercepts POST /share,
                // stashes the multipart payload in IndexedDB, and 303-
                // redirects to /share?id=<transferId> for the SPA picker.
                // `*/*` is the broad fallback; explicit MIME prefixes stay
                // first because some Chrome versions only honor declared
                // prefixes when surfacing in the share sheet.
                share_target: {
                    action: shareAction,
                    method: 'POST',
                    enctype: 'multipart/form-data',
                    params: {
                        title: 'title',
                        text: 'text',
                        url: 'url',
                        files: [
                            {
                                name: 'files',
                                accept: [
                                    'image/*',
                                    'application/pdf',
                                    'text/*',
                                    'application/json',
                                    'application/zip',
                                    '*/*'
                                ]
                            }
                        ]
                    }
                }
            },
            injectManifest: {
                globPatterns: [
                    'index.html',
                    '404.html',
                    'manifest.webmanifest',
                    'favicon.ico',
                    'apple-touch-icon-180x180.png',
                    'mask-icon.svg',
                    'pwa-64x64.png',
                    'pwa-192x192.png',
                    'assets/index-*.js',
                    'assets/locales-*.js',
                    'assets/vendor-tanstack-*.js',
                    'assets/protocol-schemas-*.js',
                    'assets/index-*.css'
                ]
            },
            devOptions: {
                enabled: true,
                type: 'module'
            }
        })
    ],
    base,
    resolve: {
        alias: {
            '@': resolve(__dirname, 'src')
        }
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (id === protocolSchemas) return 'protocol-schemas'
                    return id.startsWith(localesPath) ? 'locales' : getVendorChunkName(id)
                }
            }
        }
    }
})
