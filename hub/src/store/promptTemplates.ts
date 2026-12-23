import type { Database } from 'bun:sqlite'
import type { PromptTemplate, PromptTemplateInput } from '@hapi/protocol/schemas'

export const PROMPT_TEMPLATES_SCHEMA = `
    CREATE TABLE IF NOT EXISTS prompt_template_initializations (
        namespace TEXT PRIMARY KEY NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prompt_templates (
        namespace TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        project_path TEXT,
        pinned INTEGER NOT NULL CHECK (pinned IN (0, 1)),
        last_used_at INTEGER,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, id)
    );
`

const DEFAULT_TEMPLATES: Array<Pick<PromptTemplateInput, 'title' | 'content'>> = [
    {
        title: '先出方案',
        content: '先看相关代码，不改文件。用几句话说明现状、要改什么、怎么验证，以及需要我决定的问题。等我确认方案后再动手。'
    },
    {
        title: '按方案实现',
        content: '按已确认的方案实现。沿用现有项目约定，只改必要的地方，不动无关改动。完成后跑相关测试，说明结果和剩余问题。'
    },
    {
        title: '多 Agent 协作',
        content: '需求：{{需求描述}}\n\n请让 6.3-astra-high 先出方案，写清边界、验收标准和测试计划；等我确认后，让 6.2-sol-high 按方案实现并跑测试。主控独立审查改动、处理遗漏，再汇报验收结果。若模型不可用，先告诉我，别自行替换。'
    },
    {
        title: '最终 Code Review',
        content: '做最后一轮代码审查，不改文件。重点看行为回归、权限隔离、数据丢失和漏测。按严重程度列出可验证的问题，附文件和行号；没有发现就直说。'
    },
    {
        title: '根因排查',
        content: '先复现问题，再沿数据和调用链定位根因。区分已验证的事实和猜测，不用临时兜底掩盖问题。给出证据、最小修复办法和回归验证。'
    },
    {
        title: 'UI 交互优化',
        content: '从用户完成任务的路径出发，找卡点、误触和看不懂的地方。先看手机布局，再检查桌面、键盘操作和空白或出错时的状态。给出最小调整，不加不必要的文字。'
    },
    {
        title: '精简上下文',
        content: '把当前进度压缩成一份交接：目标、已确认的决定、关键文件、验证结果和下一步。保留必要路径和命令，略去过程日志和重复说明。'
    },
    {
        title: '部署并验证',
        content: '先核对部署目标、发布范围、必跑检查和回滚办法。按确认的范围部署，检查版本、关键流程和错误日志。最后报告已验证的结果，不把构建成功当成部署成功。'
    }
]

const COLUMNS = 'id, title, content, project_path AS projectPath, pinned, last_used_at AS lastUsedAt, updated_at AS updatedAt'
type PromptTemplateRow = Omit<PromptTemplate, 'pinned'> & { pinned: 0 | 1 }

function fromRow(row: PromptTemplateRow): PromptTemplate {
    return { ...row, pinned: row.pinned === 1 }
}

export class PromptTemplateStore {
    constructor(private readonly db: Database) {}

    list(namespace: string): PromptTemplate[] {
        this.initialize(namespace)
        return this.db.query<PromptTemplateRow, [string]>(`
            SELECT ${COLUMNS} FROM prompt_templates WHERE namespace = ?
            ORDER BY pinned DESC, last_used_at DESC, updated_at DESC, rowid
        `).all(namespace).map(fromRow)
    }

    create(namespace: string, input: PromptTemplateInput, now = Date.now()): PromptTemplate {
        const id = crypto.randomUUID()
        this.db.query(`
            INSERT INTO prompt_templates
            (namespace, id, title, content, project_path, pinned, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(namespace, id, input.title, input.content, input.projectPath, Number(input.pinned), now)
        return { id, ...input, lastUsedAt: null, updatedAt: now }
    }

    update(namespace: string, id: string, input: PromptTemplateInput, now = Date.now()): PromptTemplate | null {
        const row = this.db.query<PromptTemplateRow, [string, string, string | null, number, number, string, string]>(`
            UPDATE prompt_templates SET title = ?, content = ?, project_path = ?, pinned = ?, updated_at = ?
            WHERE namespace = ? AND id = ? RETURNING ${COLUMNS}
        `).get(input.title, input.content, input.projectPath, Number(input.pinned), now, namespace, id)
        return row ? fromRow(row) : null
    }

    delete(namespace: string, id: string): boolean {
        return this.db.query('DELETE FROM prompt_templates WHERE namespace = ? AND id = ?').run(namespace, id).changes > 0
    }

    recordUse(namespace: string, id: string, now = Date.now()): PromptTemplate | null {
        const row = this.db.query<PromptTemplateRow, [number, string, string]>(`
            UPDATE prompt_templates SET last_used_at = ?
            WHERE namespace = ? AND id = ? RETURNING ${COLUMNS}
        `).get(now, namespace, id)
        return row ? fromRow(row) : null
    }

    private initialize(namespace: string): void {
        if (this.db.query('SELECT 1 FROM prompt_template_initializations WHERE namespace = ?').get(namespace)) return
        this.db.transaction(() => {
            // The independent marker survives deletion of the last template.
            const result = this.db.query(`
                INSERT INTO prompt_template_initializations (namespace) VALUES (?)
                ON CONFLICT (namespace) DO NOTHING
            `).run(namespace)
            if (result.changes === 0) return
            // A draft may be saved before the first list request. Keep untouched
            // presets below user-created entries, in their original order.
            for (const template of DEFAULT_TEMPLATES) {
                this.create(namespace, { ...template, projectPath: null, pinned: false }, 0)
            }
        })()
    }
}
