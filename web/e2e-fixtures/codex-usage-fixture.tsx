import { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { useSessionHeaderQuota } from '../src/components/SessionHeader'
import { I18nProvider } from '../src/lib/i18n-context'
import '../src/index.css'

const params = new URLSearchParams(location.search)
const api = params.has('api')
const multi = params.has('multi')
const now = Math.floor(Date.now() / 1000)

function UsageFixture() {
    const [available, setAvailable] = useState(!params.has('zero'))
    const credits = available ? [
        { ref: 'a'.repeat(64), expiresAt: now + 864000 },
        ...(multi ? [{ ref: 'b'.repeat(64), expiresAt: now + 1728000 }, { ref: 'c'.repeat(64), expiresAt: null }] : [])
    ] : []
    const quota = useSessionHeaderQuota({
        sessionKey: 'fixture', isFetching: false, error: null, onRefresh: () => {},
        account: api ? { mode: 'api', label: 'localhost:8317', plan: null, source: 'currentConnection' }
            : { mode: 'oauth', label: multi ? 'long-account-for-a-small-screen@example.com' : 'demo@example.com', plan: '20x Pro', source: 'currentConnection' },
        model: 'gpt-5.6',
        usage: { input: 7850000, output: 203000, cachedInput: 6280000, reasoningOutput: 12000, total: 8053000, scope: 'session', updatedAt: Date.now() },
        onReset: async () => {
            setAvailable(false)
            return { outcome: 'reset' }
        },
        limits: api ? null : {
            limitId: null, limitName: null, planType: 'pro',
            primary: { usedPercent: available ? 28 : 0, windowDurationMins: 300, resetsAt: now + 7200 },
            secondary: { usedPercent: available ? 82 : 0, windowDurationMins: 10080, resetsAt: now + 301200 },
            resetBank: { availableCount: credits.length, credits },
            updatedAt: Date.now()
        }
    })
    return <main className="min-h-screen bg-[var(--app-bg)] p-6">
        <div className="flex justify-end">
            {quota?.menu && <button type="button" onClick={quota.menu.show}>Usage</button>}
            {quota?.badge}
        </div>
    </main>
}

ReactDOM.createRoot(document.getElementById('root')!).render(<I18nProvider><UsageFixture /></I18nProvider>)
