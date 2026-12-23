import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAppContext } from '@/lib/app-context'
import { useToast } from '@/lib/toast-context'
import { useTranslation } from '@/lib/use-translation'
import { randomId } from '@/lib/randomId'
import { getWorkbenchScope } from '@/lib/workbench'
import { clearDraftsAfterSend } from '@/lib/clearDraftsAfterSend'
import type { useSendMessage } from './useSendMessage'

type Send = ReturnType<typeof useSendMessage>['sendMessage']

export type PmMode = 'progress' | 'costs' | 'automation' | 'ticket' | 'input' | 'tests' | 'team' | 'settings' | 'integrations'
export type PmPanel = { sessionId: string; project?: string; mode: PmMode; ticket?: string; draft?: string }

// Chat can open the relevant control, never certify an approval, cancel work or grant a credential.
export function pmControl(message: string): Pick<PmPanel, 'mode' | 'draft'> | undefined {
    const text = message.trim().replace(/^(?:\/?pm)(?:[，,:：\s]+|$)/i, '').replace(/[？?。！!]+$/, '')
        .replace(/^(?:请|麻烦)?(?:帮我|给我)?(?:看一下|打开|看看|查看|查询|显示|汇报一下|汇报)?/, '').trim()
    if (!text) return /^\/?pm$/i.test(message.trim()) ? { mode: 'progress' } : undefined
    if (/^(?:项目)?(?:成本|费用|开销|用量|token[s]?\s*(?:消耗量?|用量|费用|成本)?|costs?|usage)$/i.test(text)) return { mode: 'costs' }
    if (/^(?:项目)?(?:自动级别|自动化级别|自动化|(?:PM\s*)?(?:协助|托管)|人工确认|automation)$/i.test(text)) return { mode: 'automation' }
    if (/^(?:驾驶舱|项目驾驶舱|cockpit|项目|项目管理|帮助|菜单|项目进度|进度|当前进度|里程碑事件?|里程碑|项目里程碑|项目进展|项目进度怎么样了?|进展如何|progress|status|milestones|help)$/i.test(text)) return { mode: 'progress' }
    if (/^(?:项目设置|设置|修改项目名称|重命名项目|绑定|settings|bind)$/i.test(text)) return { mode: 'settings' }
    if (/^(?:团队|成员|团队成员|team)$/i.test(text)) return { mode: 'team' }
    if (/^(?:配置|授权|管理|刷新|同步|关闭|启用|撤销|轮换|关联)?(?:项目)?(?:外部接入|仓库|流水线|测试流水线|禅道|webhook|密钥|integrations|repositories|pipeline)$/i.test(text)) return { mode: 'integrations' }
    if (/^(?:录入事项|建单|新建|新需求|新建需求|创建需求|new)$/i.test(text)) return { mode: 'input' }
    const tests = /^(?:(?:追加|添加|补充)(?:测试)?用例|tests)(?:[：:\s]+([\s\S]+))?$/i.exec(text)
    if (tests) return { mode: 'tests', draft: tests[1] }
    if (/^(?:(?:项目|任务|事项|当前)?(?:阻塞了?|卡住了?)(?:怎么(?:办|处理|解决|恢复)|原因|详情)?|(?:如何|怎么)?(?:解除|解决|处理|查看)(?:当前|项目|任务)?阻塞|哪里卡住了?|卡在哪里了?|blockers?|unblock)$/i.test(text)) return { mode: 'ticket' }
    if (/^(?:事项|任务|任务列表|收件箱|看板|待办|处理事项|确认需求|批准方案|同意开发|验收完成|问 PM|审批|待确认|阻塞|(?:启动|继续|取消|验收|恢复|批准|通过|同意|确认|开始)(?:开发|任务|事项|需求|当前事项|当前任务|方案|执行)?|tasks|start|approve|cancel|accept|resume|inbox)$/i.test(text)) return { mode: 'ticket' }
    return undefined
}

// Only an explicit creation request in the project's own PM chat starts intake.
// Questions, decisions, scheduled sends, attachments and other chats retain normal send semantics.
export function pmRequest(text: string): string | undefined {
    const raw = text.trim()
    if (/[?？]$/.test(raw)) return
    if (/^\/pm\s+\S/i.test(raw)) return raw.slice(3).trim()
    const intent = /^(?:PM[，,:：\s]*)?(?:请|麻烦)?(?:帮我|给我|帮忙)?(?:创建|新建|新增|登记|录入|安排|提交).{0,80}(?:需求|功能|缺陷|任务|问题|bug|工单)/i
    if (intent.test(raw) || /^(?:please\s+)?(?:create|open|file|add)\s+(?:an?\s+)?(?:new\s+)?(?:task|ticket|bug|feature|requirement)\b/i.test(raw)) return raw
    return undefined
}

export function usePmSend(sessionId: string, project: string | undefined, normal: Send, quick = false) {
    const { api, baseUrl, token } = useAppContext()
    const { locale } = useTranslation()
    const { addToast } = useToast()
    const cache = useQueryClient()
    const [panel, setPanel] = useState<PmPanel>()
    const [pending, setPending] = useState(false)
    const retry = useRef<{ sessionId: string; text: string; eventId: string } | undefined>(undefined)
    const inFlight = useRef(false)
    const active = useRef<string | null>(sessionId)
    useEffect(() => {
        active.current = sessionId
        setPanel(undefined)
        return () => { active.current = null }
    }, [sessionId])

    const send = useCallback<Send>(async (message, files, at) => {
        if (files?.length || at != null) return normal(message, files, at)
        if (inFlight.current) return false
        const control = project ? pmControl(message) : /^\/pm\s+(?:绑定|bind)$/i.test(message.trim()) ? { mode: 'progress' as const } : undefined
        if (control) {
            setPanel({ project, sessionId, ...control })
            if (!quick) clearDraftsAfterSend(sessionId, sessionId)
            return true
        }
        const text = pmRequest(message)
        if (!text || !project) return normal(message, files, at)
        const cn = locale === 'zh-CN'
        if (text.length > 2400) {
            addToast({ title: cn ? '请将需求缩短到 2400 字以内' : 'Limit the request to 2400 characters', sessionId, url: '', kind: 'error' })
            return false
        }
        if (retry.current?.text !== text || retry.current.sessionId !== sessionId) retry.current = { text, sessionId, eventId: randomId() }
        inFlight.current = true
        setPending(true)
        try {
            const { ticket } = await api.projectCommand(project, { op: 'pm', pmSessionId: sessionId, text, eventId: retry.current.eventId })
            if (!ticket) throw new Error(cn ? '未收到事项编号' : 'Missing ticket ID')
            retry.current = undefined
            if (!quick) clearDraftsAfterSend(sessionId, sessionId)
            void cache.invalidateQueries({ queryKey: ['projects', getWorkbenchScope(baseUrl, token), project] })
            if (active.current === sessionId) setPanel({ project, ticket, sessionId, mode: 'ticket' })
            return true
        } catch (error) {
            addToast({ title: cn ? 'PM 未确认接单' : 'PM intake not confirmed', body: error instanceof Error ? error.message : '',
                sessionId, url: '', kind: 'error' })
            return false
        } finally {
            setPending(false)
            inFlight.current = false
        }
    }, [project, normal, locale, sessionId, addToast, api, cache, baseUrl, token, quick])
    return { pending, send, panel: panel?.sessionId === sessionId ? panel : undefined, close: () => setPanel(undefined) }
}
