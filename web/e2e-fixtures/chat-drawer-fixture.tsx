import React, { useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '../src/index.css'
import { ChatDetailDialog } from '../src/components/ui/ChatDetailDialog'
import { SessionDetailSurface } from '../src/components/SessionDetailSurface'
import { useChatPreview } from '../src/components/ChatPreviewContext'
import { I18nProvider } from '../src/lib/i18n-context'
import { QuestionAnswerForm } from '../src/components/ToolCard/QuestionAnswerForm'
import { TerminalExecutionDrawer } from '../src/components/ToolCard/TerminalExecutionDrawer'
import { MarkdownRenderer } from '../src/components/MarkdownRenderer'
import { QuestionAnswerBubble } from '../src/components/AssistantChat/messages/QuestionAnswerBubble'
import { ImagePreview } from '../src/components/ImagePreview'
import { EditView } from '../src/components/ToolCard/views/EditView'
import { ToolCard } from '../src/components/ToolCard/ToolCard'
import { Toast } from '../src/components/ui/Toast'
import type { ApiClient } from '../src/api/client'
import { localServiceLaunchHref } from '../src/lib/local-service-links'
import { HappyChatProvider } from '../src/components/AssistantChat/context'
import { UserBubbleContent } from '../src/components/AssistantChat/messages/user-bubble'

const reviewStartedAt = Date.now() - 45_000

const api = {
    readCodexSessionFile: async () => ({ success: false, error: new URLSearchParams(location.search).get('file-error') || 'ENOENT: no such file /private/example.png' }),
    openLocalService: async () => ({ url: location.origin + '/__shapi_local/embed/' + 'b'.repeat(64) + '/local-app', expiresAt: Date.now() + 60_000 }),
    readSessionFile: async () => ({ success: true, content: btoa(Array.from({ length: 100 }, (_, i) => `const line${i + 1} = "hello"`).join('\n')) }),
    getGitDiffFile: async () => ({ success: true, stdout: '+added line\n-removed line' }),
    readSkill: async () => ({
        success: true,
        content: [
            '---',
            'name: hapi-upgrade',
            'description: Upgrade HAPI safely.',
            '---',
            '',
            '# HAPI Upgrade',
            '',
            'Build, publish, and verify the HAPI Hub and Runner.',
            '',
            '## Workflow',
            '',
            '1. Run the required checks.',
            '2. Publish the selected release track.',
            '3. Verify service health.',
            '',
            '> Hub/Web and Runner releases are independent.',
        ].join('\n')
    })
} as unknown as ApiClient

function Content() {
    const preview = useChatPreview()
    const [question, setQuestion] = useState(false)
    const [terminal, setTerminal] = useState(false)
    const [terminalLines, setTerminalLines] = useState(100)
    useEffect(() => {
        const update = (event: Event) => setTerminalLines((event as CustomEvent<number>).detail)
        window.addEventListener('fixture-terminal-lines', update)
        return () => window.removeEventListener('fixture-terminal-lines', update)
    }, [])
    const [sent, setSent] = useState(0)
    if (new URLSearchParams(location.search).has('toast-preview')) {
        return <main className="min-h-full bg-[var(--app-bg)] px-3 pt-28">
            <Toast kind="success" title="Copied" body="Path copied to clipboard." onClose={() => {}} />
        </main>
    }
    if (new URLSearchParams(location.search).has('skill-detail')) {
        return <HappyChatProvider value={{
            api,
            sessionId: 'fixture-session',
            metadata: null,
            terminalToolDisplayMode: 'compact',
            disabled: false,
            onRefresh: () => {},
            hasMoreMessages: false,
            isLoadingMoreMessages: false,
            loadOlderMessagesPreservingScroll: async () => false
        }}>
            <main className="min-h-full bg-[var(--app-chat-canvas)] px-4 pt-24">
                <div className="happy-user-bubble ml-auto w-fit max-w-[88%] rounded-[1.35rem] rounded-br-[0.5rem] border border-[var(--app-chat-user-border)] bg-[var(--app-chat-user-surface-bg)] px-4 py-2.5 text-[var(--app-chat-user-fg)]">
                    <UserBubbleContent text="$hapi-upgrade" />
                </div>
            </main>
        </HappyChatProvider>
    }
    if (new URLSearchParams(location.search).has('markdown-style')) {
        const markdown = [
            '# Migration plan',
            '',
            'This note outlines the plan to migrate our existing REST API to the new version. The goal is to improve reliability, simplify the developer experience, and minimize production risk.',
            '',
            '## What changes',
            '',
            '- Move from REST v1 to v2 endpoints',
            '- Update authentication from API keys to OAuth 2.0',
            '- Adjust response formats for dates and error codes',
            '',
            '> Keep the rollout reversible.',
            '',
            '## Key endpoints',
            '',
            '| Endpoint | Change |',
            '| --- | --- |',
            '| `/v1/users` | → `/v2/users` |',
            '| `/v1/projects` | → `/v2/projects` |',
            '| `/v1/analytics` | → `/v2/analytics` |',
            '',
            '### Example: create a user',
            '',
            'The `v2` API uses JSON and returns a richer user object.',
            '',
            '```ts',
            "const res = await fetch('/v2/users', {",
            "    method: 'POST',",
            "    body: JSON.stringify({ name: 'Ada Lovelace' }),",
            '})',
            '```',
        ].join('\n')
        return <main className="min-h-full overflow-auto bg-[var(--app-bg)] px-5 pb-12 pt-5">
            <div className="mx-auto max-w-[42rem]">
                <div className="mb-6 text-lg font-semibold">API migration notes</div>
                <div className="happy-assistant-message">
                    <MarkdownRenderer standalone content={markdown} />
                </div>
            </div>
        </main>
    }
    if (new URLSearchParams(location.search).has('chat-table-overflow')) {
        const markdown = [
            '| 方法 | 用途 | 参数 |',
            '| --- | --- | --- |',
            '| `ProductSyncTask` | 小麦商品建模审核结果反查，不是普通商品全量同步 | `AUDIT`, `APPROVED` |',
            '| `ExecutionReconcileTask` | 查询小麦未完成操作的结果并处理本地收尾，不重新发送三方写请求 | 留空 |'
        ].join('\n')
        return <main className="min-h-full max-w-full overflow-x-hidden bg-[var(--app-bg)] px-5 pt-5">
            <div className="happy-assistant-message min-w-0 max-w-full">
                <MarkdownRenderer standalone content={markdown} />
            </div>
        </main>
    }
    return <>
        <header className="p-5 text-lg font-semibold">SHAPI · Chat drawer test</header>
        <main className="flex-1 space-y-4 overflow-auto p-5">
            <p>Details stay here. Your conversation does not go away.</p>
            <ChatDetailDialog title="Short detail" subtitle="A little more detail" trigger={<button className="block rounded-xl border p-3">Short detail</button>}>
                <p>Just one line.</p>
            </ChatDetailDialog>
            <ChatDetailDialog title="Long detail" trigger={<button className="block rounded-xl border p-3">Long detail</button>}>
                {Array.from({ length: 100 }, (_, i) => <p className="py-2" key={i}>Log line {i + 1}: completed successfully.</p>)}
            </ChatDetailDialog>
            <ChatDetailDialog title="Long edit" trigger={<button className="block rounded-xl border p-3">Long edit</button>}>
                <EditView metadata={null} surface="dialog" block={{
                    kind: 'tool-call', id: 'edit', localId: null, createdAt: 100, children: [],
                    tool: { id: 'edit', name: 'Edit', state: 'completed', input: { file_path: 'large.ts', old_string: '', new_string: Array.from({ length: 200 }, (_, i) => `updated line ${i + 1}`).join('\n') }, result: 'OK', createdAt: 100, startedAt: 100, completedAt: 200, description: null }
                }} />
            </ChatDetailDialog>
            <button className="block rounded-xl border p-3" onClick={() => setTerminal(true)}>Terminal detail</button>
            <TerminalExecutionDrawer open={terminal} onOpenChange={setTerminal} block={{
                kind: 'tool-call', id: 'terminal', localId: null, createdAt: 100, children: [],
                tool: { id: 'terminal', name: 'CodexBash', state: 'completed', input: { command: new URLSearchParams(location.search).has('overflow-command') ? 'echo long command\n'.repeat(80) : new URLSearchParams(location.search).has('long-command') ? 'cat /workspace/' + 'long-folder/'.repeat(20) + 'build.log' : 'bun run test:web', cwd: '/workspace/hapi' },
                    result: { stdout: (new URLSearchParams(location.search).has('leading-output') ? '\n\n' : '') + Array.from({length: terminalLines}, (_, i) => `Test ${i + 1} passed`).join('\n'), exit_code: 0 },
                    createdAt: 100, startedAt: 200, completedAt: 2450, description: null }
            }} />
            <button className="block rounded-xl border p-3" onClick={() => preview?.({ type: 'file', api, source: { type: 'session', sessionId: 'fixture' }, workspacePath: '/workspace/hapi', path: 'src/example.ts', line: 80 })}>File preview</button>
            <button className="block rounded-xl border p-3" onClick={() => preview?.({ type: 'file', api, source: { type: 'native-codex', machineId: 'fixture-machine', sessionId: 'fixture' }, path: 'example.ts' })}>Unavailable file preview</button>
            <button className="block rounded-xl border p-3" onClick={() => preview?.({ type: 'url', url: 'https://example.com/' })}>Web preview</button>
            <MarkdownRenderer standalone content="[Content web link](/content/article)" />
            <button className="block rounded-xl border p-3" onClick={() => preview?.({ type: 'url', url: localServiceLaunchHref('http://localhost:3000/', { type: 'session', sessionId: 'fixture' })!, localService: { api, request: { source: { type: 'session', sessionId: 'fixture' }, url: 'http://localhost:3000/' } } })}>Local service preview</button>
            <button className="block rounded-xl border p-3" onClick={() => setQuestion(true)}>Choose options</button>
            {question ? <QuestionAnswerForm questions={[{ id: 'colors', header: 'Preferences', question: 'Pick colors', multiSelect: true, options: [
                { value: 'blue', label: 'Blue', description: 'The color of the sky' }, { value: 'green', label: 'Green', description: 'The color of leaves' }
            ] }]} disabled={false} onSubmit={async () => { setSent((n) => n + 1); await new Promise((resolve) => setTimeout(resolve, 500)) }} onDone={() => setQuestion(false)} textPlaceholder="Type your answer" /> : null}
            <QuestionAnswerBubble answer={{ items: [{
                question: 'Which app should open the note?', answers: ['Notes'],
                options: [
                    { label: 'Notes', description: '[Open note](obsidian://open?vault=fixture)', selected: true },
                    { label: 'Browser', description: 'Keep reading on the web', selected: false }
                ]
            }] }} />
            <ChatDetailDialog title="Linked details" testId="linked-details-drawer" trigger={<button className="block rounded-xl border p-3">Linked details</button>}>
                <MarkdownRenderer standalone content="[Open note](obsidian://open?vault=fixture)" />
                <button className="min-h-11" onClick={() => preview?.({ type: 'file', api, source: { type: 'session', sessionId: 'fixture' }, workspacePath: '/workspace/hapi', path: 'src/example.ts' })}>Nested file</button>
            </ChatDetailDialog>
            <ImagePreview src={'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#406f99"/><circle cx="300" cy="200" r="100" fill="#eef2f7"/></svg>')}
                fileName="sample.svg" label="Example image" buttonClassName="block w-40 rounded-xl border p-2" />
            <output data-testid="sent-count">{sent}</output>
            <ToolCard api={api} sessionId="fixture" metadata={null} terminalToolDisplayMode="compact" disabled={false} onDone={() => {}} block={{
                kind: 'tool-call', id: 'subagent-review', localId: null, createdAt: 100,
                children: new URLSearchParams(location.search).has('subagent-overflow') ? [
                    { kind: 'tool-call' as const, id: 'subagent-command', localId: null, createdAt: 101, children: [],
                        tool: { id: 'subagent-command', name: 'CodexBash', state: 'completed' as const,
                            input: { command: 'cat /workspace/' + 'very-long-directory/'.repeat(18) + 'report.log' },
                            result: { stdout: 'x'.repeat(600), exit_code: 0 },
                            createdAt: 101, startedAt: 101, completedAt: 102, description: null } },
                    { kind: 'agent-text' as const, id: 'subagent-long-text', localId: null, createdAt: 102,
                        text: 'Result: ' + 'long-unbroken-identifier'.repeat(24) }
                ] : Array.from({ length: 18 }, (_, i) => ({
                    kind: 'agent-text', id: `review-line-${i}`, localId: null, createdAt: 100 + i,
                    text: `Review step ${i + 1}: checked keyboard focus and scrolling. No layout shift found.`
                })),
                tool: { id: 'subagent-review', name: 'CodexAgent', state: 'running',
                    input: { summary: 'Drawer review', activity: 'Checking mobile drawer interactions', agent_type: 'reviewer',
                        model: 'test-model', reasoning_effort: 'high', agentId: 'review-agent-identifier',
                        prompt: 'Review the drawer height, drag gestures, keyboard focus, and light/dark theme contrast.' },
                    createdAt: reviewStartedAt, startedAt: reviewStartedAt, completedAt: null, description: null }
            }} />
        </main>
        <footer data-testid="composer" className="shrink-0 border-t bg-[var(--app-bg)] p-4">
            <div className="rounded-2xl border p-4">Message SHAPI…</div>
        </footer>
    </>
}
ReactDOM.createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider><SessionDetailSurface source="hapi"><Content /></SessionDetailSurface></I18nProvider>
    </QueryClientProvider>
)
