import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '../src/index.css'
import { ApiClient } from '../src/api/client'
import { AppContextProvider } from '../src/lib/app-context'
import { I18nProvider } from '../src/lib/i18n-context'
import AutomationCenter from '../src/components/AutomationCenter'

const baseUrl = localStorage.getItem('automation-test-base')
if (!baseUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseUrl)) throw new Error('Expected a local fixture')
const sessionId = new URLSearchParams(location.search).get('session') ?? undefined
const api = new ApiClient('fixture', { baseUrl })
createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AppContextProvider value={{ api, baseUrl: '', token: 'fixture', user: { id: 1, workspaceId: 'sandbox' } }}>
            <I18nProvider>
                <div className="flex h-dvh flex-col"><AutomationCenter sessionId={sessionId} back={() => history.back()} openTask={() => {}} /></div>
            </I18nProvider>
        </AppContextProvider>
    </QueryClientProvider>
)
