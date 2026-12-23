import { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Folder, FolderOpen } from 'lucide-react'
import type { SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import { type Browse } from './navigation'
import { Glyph, useLabel } from './ui'

export const hiddenDirectory = /^(node_modules|target|dist|build|out|coverage|\.next|\.gradle)$/
const maxChainLength = 32

type TreeProps = {
    active: string
    expanded: Set<string>
    toggle: (dir: string) => void
    open: (path: string) => void
    browse: Browse
    showAll: boolean
    changes: Map<string, string>
}

type Branch = { path: string; result: SessionFileBrowserResponse }

async function readBranch(browse: Browse, path: string, signal: AbortSignal): Promise<Branch> {
    for (let length = 1; ; length++) {
        const result = await browse({ action: 'directory', path }, signal)
        const child = result.entries?.length === 1 ? result.entries[0] : undefined
        // Keep the root lazy and never implicitly descend into build output.
        if (!path || signal.aborted || !result.success || result.truncated || length >= maxChainLength
            || child?.type !== 'directory' || hiddenDirectory.test(child.name)) {
            return { path, result }
        }
        path += '/' + child.name
    }
}

function FolderRow({ tree, parent, name, depth }: { tree: TreeProps; parent: string; name: string; depth: number }) {
    const { expanded, toggle, changes } = tree
    const path = parent + name
    const shown = expanded.has(path)
    // Keep the compact label on collapse, but release the directory contents.
    const [end, setEnd] = useState(path)
    const label = end.slice(parent.length).replaceAll('/', '.')
    return <div>
        <button className="cv-row" style={{ paddingLeft: 8 + depth * 16 }} title={end}
            aria-expanded={shown} onClick={() => toggle(path)}>
            {shown ? <><ChevronDown /><FolderOpen /></> : <><ChevronRight /><Folder /></>}
            <span data-change={changes.get(end)}>{label}</span>
        </button>
        {shown && <Directory tree={tree} initialPath={end} depth={depth + 1} onResolved={setEnd} />}
    </div>
}

export function ProjectTree(props: TreeProps) {
    return <Directory tree={props} initialPath="" depth={0} />
}

function Directory({ tree, initialPath, depth, onResolved }: {
    tree: TreeProps
    initialPath: string
    depth: number
    onResolved?: (path: string) => void
}) {
    const { browse, active, open, showAll, changes } = tree
    // Start at the known endpoint on reopen. Updating its label must not trigger a second read.
    const [path] = useState(initialPath)
    const [branch, setBranch] = useState<Branch>()
    const label = useLabel()
    useEffect(() => {
        const controller = new AbortController()
        readBranch(browse, path, controller.signal).then(data => {
            if (controller.signal.aborted) return
            setBranch(data)
            onResolved?.(data.path)
        }, () => {
            if (!controller.signal.aborted) setBranch({ path, result: { success: false } })
        })
        return () => controller.abort()
    }, [browse, path, onResolved])
    if (!branch) return <div className="cv-note">…</div>
    const { result } = branch
    if (!result.success) return <div className="cv-note">{label('目录不可用', 'Directory unavailable')}</div>
    const parent = branch.path ? branch.path + '/' : ''
    return <>
        {result.entries?.map(entry => {
            const target = parent + entry.name
            if (entry.type === 'directory') {
                if (!showAll && hiddenDirectory.test(entry.name)) return null
                return <FolderRow key={target} tree={tree} parent={parent} name={entry.name} depth={depth} />
            }
            if (entry.type !== 'file') return null
            return <button key={target} className="cv-row" style={{ paddingLeft: 8 + depth * 16 }} title={target}
                ref={node => { if (node && active === target && node.dataset.locate !== '1') {
                    node.dataset.locate = '1'
                    node.scrollIntoView?.({ block: 'nearest' })
                } }}
                aria-current={active === target ? 'page' : undefined} onClick={() => open(target)}>
                <i /><Glyph path={target} />
                <span data-change={changes.get(target)}>{entry.name}</span>
            </button>
        })}
        {result.truncated && <div className="cv-note">{label('仅显示前 1000 项', 'First 1000 entries')}</div>}
    </>
}
