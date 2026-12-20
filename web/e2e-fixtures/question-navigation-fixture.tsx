import { useEffect, useDeferredValue, useMemo, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { ApiClient } from '../src/api/client'
import { normalizeDecryptedMessage } from '../src/chat/normalize'
import { reduceChatBlocks } from '../src/chat/reducer'
import { CodexSessionContextPage } from '../src/components/CodexSessionContextPage'
import { ingestIncomingMessages } from '../src/lib/message-window-store'
import { HappyThread } from '../src/components/AssistantChat/HappyThread'
import { useMessages } from '../src/hooks/queries/useMessages'
import { useHappyRuntime } from '../src/lib/assistant-runtime'
import { I18nProvider } from '../src/lib/i18n-context'
import { ToastProvider } from '../src/lib/toast-context'
import '../src/index.css'

// Only the HTTP responses are mocked by Playwright. Exercise the actual
// cursor store, deferred render, normalizer and assistant-ui DOM.
const api = new ApiClient('fixture')
const sessionId = 'question-navigation-fixture'
function Thread() {
    useEffect(() => {
        function receive() {
            ingestIncomingMessages(sessionId, [{
                id: 'm801', seq: 801, localId: null, createdAt: 1700000801000, invokedAt: 1700000801000,
                content: { role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'New live reply' } } }
            }])
        }
        window.addEventListener('fixture:incoming', receive)
        return () => window.removeEventListener('fixture:incoming', receive)
    }, [])
    const history = useMessages(api, sessionId)
    const [open, setOpen] = useState(false)
    const { messages, messagesVersion } = history
    const snapshot = useDeferredValue(useMemo(() => ({ messages, messagesVersion }), [messages, messagesVersion]))
    const blocks = useMemo(() => reduceChatBlocks(snapshot.messages.flatMap(row => normalizeDecryptedMessage(row) ?? []), null).blocks, [snapshot])
    const runtime = useHappyRuntime({ session: { active: true, thinking: false }, blocks,
        isSending: false, onSendMessage: () => {}, onAbort: async () => {} })
    return <AssistantRuntimeProvider runtime={runtime}>
        <main data-chat-drawer-background className="relative flex h-dvh flex-col" data-oldest={snapshot.messages[0]?.seq} data-newest={snapshot.messages.at(-1)?.seq}>
            <HappyThread api={api} sessionId={sessionId} metadata={null} disabled={false}
                onRefresh={history.refetch} onFlushPending={history.flushPending} onAtBottomChange={history.setAtBottom}
                isLoadingMessages={history.isLoadingInitial} messagesWarning={history.warning}
                hasMoreMessages={history.hasMore} hasNewerMessages={history.hasNewer}
                isLoadingMoreMessages={history.isLoadingMore} isLoadingNewerMessages={history.isLoadingNewer}
                onLoadMore={history.loadMore} onLoadNewer={history.loadNewer}
                pendingCount={history.pendingCount} rawMessagesCount={snapshot.messages.length}
                normalizedMessagesCount={blocks.length} messagesVersion={snapshot.messagesVersion}
                sourceMessagesVersion={messagesVersion} toolGroupRunActive={false} toolGroupCompletionKey={null}
                forceScrollToken={0} outlineOpen={open} promptBlocks={blocks} onOutlineOpenChange={setOpen}
                topInset={68} bottomInset={104} />
        </main>
    </AssistantRuntimeProvider>
}
ReactDOM.createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={new QueryClient()}><I18nProvider><ToastProvider>
        {location.search.includes('native')
            ? <CodexSessionContextPage api={api} sessionId={sessionId} machineId="fixture" onBack={() => {}} onForked={() => {}} />
            : <Thread />}
    </ToastProvider></I18nProvider></QueryClientProvider>
)
