import { useEffect, useState } from 'react'
import { GitCommitHorizontal, X } from 'lucide-react'
import type { SessionFileBrowserResponse } from '@hapi/protocol/apiTypes'
import { filename, type Browse } from './navigation'
import { Tool, useLabel } from './ui'

export function FileHistory({ browse, path, line, commit, open, close }: {
    browse: Browse; path: string; line?: number; commit?: string
    open: (hash: string) => void; close: () => void
}) {
    const label = useLabel()
    const [result, setResult] = useState<SessionFileBrowserResponse>()
    useEffect(() => {
        let live = true
        browse(line ? { action: 'blame', path, line, commit } : { action: 'history', path })
            .then(data => { if (live) setResult(data) }, () => { if (live) setResult({ success: false }) })
        return () => { live = false }
    }, [browse, path, line, commit])
    const title = line ? label('行记录', 'Line history') : label('文件历史', 'File history')
    return <div className="cv-shade" onClick={close}>
        <div role="dialog" aria-label={title} className="cv-search" onClick={e => e.stopPropagation()}>
            <header><strong>{title} · {filename(path)}{line ? ':' + line : ''}</strong>
                <Tool title={label('关闭', 'Close')} onClick={close}><X /></Tool></header>
            <div className="cv-results">
                {!result ? <div className="cv-note">…</div> : !result.commits ?
                    <div className="cv-note">{label('无法读取，请检查 Git 仓库和 Runner 版本', 'Check Git repository and Runner version')}</div>
                    : !result.commits.length ? <div className="cv-note">{line ? label('此行尚未提交', 'Uncommitted line') : label('暂无提交', 'No commits')}</div>
                    : result.commits.map(item => <button type="button" key={item.hash} className="cv-row cv-commit" onClick={() => open(item.hash)}>
                        <GitCommitHorizontal /><span>{item.subject}<small>{item.hash.slice(0, 8)} · {item.author} · {new Date(item.timestamp).toLocaleString()}</small></span>
                    </button>)}
                {result?.truncated && <div className="cv-note">{label('仅显示最近 40 条提交', 'Latest 40 commits')}</div>}
            </div>
        </div>
    </div>
}
