import { WorkspaceSearchProvider } from '../src/components/WorkspaceSearch/Entry'
import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiClient } from '../src/api/client'
import { SessionActionMenu } from '../src/components/SessionActionMenu'
import { useFileOverlap } from '../src/components/session-details/FileOverlapNotice'
import { listenForCode } from '../src/components/CodeViewer/codeQuote'
import { ViewerProvider } from '../src/components/CodeViewer/Entry'
import { TurnChangesCard } from '../src/components/AssistantChat/messages/TurnChangesCard'
import { SessionFilesDrawer } from '../src/components/SessionFiles/SessionFilesDrawer'
import { DirectoryPickerDrawer } from '../src/components/DirectoryPickerDrawer'
import { I18nProvider } from '../src/lib/i18n-context'
import type { SessionFileBrowserRequest, SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import type { Machine } from '../src/types/api'
import '../src/index.css'

const entries = [
    { name: 'components', type: 'directory' as const }, { name: 'hooks', type: 'directory' as const }, { name: 'routes', type: 'directory' as const },
    { name: 'README.md', type: 'file' as const, size: 4200 }, { name: 'index.ts', type: 'file' as const, size: 2800 }, { name: 'preview.png', type: 'file' as const, size: 128000 }
]
class FixtureApi extends ApiClient {
    async browseCodexSessionFiles(_id: string, _machineId: string, request: SessionFileBrowserRequest): Promise<SessionFileBrowserResponse> {
        if (request.action === 'changes') return { success: true, isGitRepository: true, status: '# branch.head feature/files\n? README.md\n? index.ts\n? preview.png\n', unstaged: '', staged: '' }
        if (request.action === 'diff') return { success: true, stdout: '' }
        return { success: true, entries }
    }
    async readCodexSessionFile() { return { success: true, content: btoa('# Project files\n\nPreview stays inside this sheet.') } }
    async listMachineDirectory() { return { success: true, entries } }
}
const viewer = new URLSearchParams(location.search).get('viewer')
const api = viewer ? new ApiClient('fixture') : new FixtureApi('fixture-no-network')
const machines = [{ id: 'fixture', active: true, metadata: { host: 'Mac', displayName: 'Mac', workspaceRoots: ['/workspace/hapi'], platform: 'darwin' } }] as Machine[]
const source = viewer === 'session' ? { type: 'session' as const, sessionId: 'fixture' }
    : { type: 'native-codex' as const, sessionId: 'fixture', machineId: 'fixture' }
function Overlap() {
    return useFileOverlap({
        api, machineId: 'fixture', root: '/workspace/hapi', running: true,
        ...(viewer === 'session' ? { managedId: 'fixture' } : { nativeId: 'fixture' }),
        blocks: [{ kind: 'tool-call', id: 'edit', localId: null, createdAt: 5, children: [],
            tool: { name: 'Write', id: 'edit', input: { file_path: 'Order.java', content: 'updated' },
                result: { success: true }, state: 'completed', createdAt: 5, startedAt: 5, completedAt: 6, description: null } }]
    })
}
function Fixture() {
    const [draft, setDraft] = useState('')
    React.useEffect(() => listenForCode(viewer === 'session' ? 'fixture' : 'codex-native-fixture', setDraft), [])
    const [menu, setMenu] = useState(false)
    const anchor = React.useRef<HTMLButtonElement>(null)
    const [open, setOpen] = useState(!new URLSearchParams(location.search).has('search'))
    const [picker, setPicker] = useState(false)
    const [selected, setSelected] = useState('')
    return <main className="min-h-dvh bg-[var(--app-bg)] p-5" data-drawer-page-background><h1 className="text-2xl font-semibold">SHAPI</h1><p className="mt-5">可以在这里浏览项目文件。</p>
        <button className="m-3 min-h-11 text-blue-600" onClick={() => setOpen(true)}>Files</button>
        <button className="m-3 min-h-11 text-blue-600" onClick={() => setPicker(true)}>Choose directory</button><output>{selected}</output>
        {viewer && <WorkspaceSearchProvider project={{ api, source, workspacePath: '/workspace/hapi' }}>
            <ViewerProvider project={{ api, source, workspacePath: '/workspace/hapi' }}>
            <button ref={anchor} className="absolute right-4 top-4" onClick={() => setMenu(true)}>Actions</button>
            <SessionActionMenu isOpen={menu} anchorRef={anchor} onClose={() => setMenu(false)} sessionActive
                vpn={new URLSearchParams(location.search).has('proxy') ? { api, machineId: source.type === 'session' ? 'managed' : source.machineId } : undefined}
                onToggleFiles={() => setOpen(true)} onGitBranches={() => {}} onArchive={() => {}}
                onHandoff={() => {}} onOpenPipelines={() => {}} onConfigureDingTalk={() => {}}
                onOpenTasks={() => {}} onCreateMonitor={() => {}} onOpenSchedules={() => {}}
                onResetContext={() => {}} onReleaseControl={() => {}} onConfigureWechat={() => {}} />
            <Overlap />
            <output data-testid="draft">{draft}</output>
            <TurnChangesCard workspacePath="/workspace/hapi" changes={{ lines: null, files: [
                { path: 'Order.java', lines: null, changes: [{ path: 'Order.java', diffs: ['@@ -2,1 +3,1 @@\n+return new User();'] }] },
                { path: 'Old.java', lines: null, changes: [{ path: 'Old.java', kind: 'deleted', diffs: [] }] }
            ] }} />
            </ViewerProvider>
        </WorkspaceSearchProvider>}
        <SessionFilesDrawer api={api} source={source} cwd="/workspace/hapi" open={open} onOpenChange={setOpen} />
        <DirectoryPickerDrawer api={api} machines={machines} machinesLoading={false} initialMachineId="fixture" open={picker} onOpenChange={setPicker} onSelect={(_, path) => setSelected(path)} />
    </main>
}
ReactDOM.createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><I18nProvider><Fixture /></I18nProvider></QueryClientProvider>)
