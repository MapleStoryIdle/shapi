import { randomUUID } from 'node:crypto'
import { DINGTALK_TURN_TEXT_LIMIT, type DingTalkStep } from './turnOutput'
import type { DingTalkMediaClient } from './media'

const TEMPLATE = '02fcf2f4-5e02-4a85-b672-46d1f715543e.schema'
const FRAME_INTERVAL_MS = 1_000
const STOPPED = '处理已结束。'

const stepTitles = { read: '读取文件', search: '搜索', list: '查看目录', edit: '修改文件', command: '执行命令', tool: '调用工具' }
const stepLabels = { done: '已完成', failed: '失败', running: '进行中' }

export function formatDingTalkProgress(text: string, steps: DingTalkStep[] = []): string {
    const groups: { kind: DingTalkStep['kind']; file?: string; counts: Record<DingTalkStep['state'], number> }[] = []
    for (const step of steps) {
        const prior = groups.at(-1)
        if (prior && prior.kind === step.kind && prior.file === step.file) {
            prior.counts[step.state]++
        } else {
            const counts = { done: 0, failed: 0, running: 0 }
            counts[step.state]++
            groups.push({ kind: step.kind, file: step.file, counts })
        }
    }
    const lines = groups.length ? ['**操作进度**'] : []
    for (const { kind, file, counts } of groups) {
        const multiple = counts.done + counts.failed + counts.running > 1
        const status = (['done', 'failed', 'running'] as const).flatMap(state =>
            counts[state] ? [stepLabels[state] + (multiple ? ` ${counts[state]} 次` : '')] : [])
        lines.push(`${stepTitles[kind]}${file ? ' `' + file + '`' : ''} · ${status.join(' / ')}`)
    }
    const body = text.trim()
    if (body) lines.push(body)
    const content = lines.join('\n\n')
    // Keep the answer intact when adding the progress rows would push it over the limit.
    return (content.length <= DINGTALK_TURN_TEXT_LIMIT || !body ? content : body).slice(0, DINGTALK_TURN_TEXT_LIMIT)
}

function cardData(flowStatus: '2' | '3', msgContent: string) {
    return { cardParamMap: {
        flowStatus,
        msgContent,
        staticMsgContent: '',
        sys_full_json_obj: '{"order":["msgContent"]}',
        config: '{"autoLayout":true}'
    } }
}

export type DingTalkCardTarget = { mode: 'group' | 'direct'; targetId: string; robotCode: string }
export type DingTalkReplyCard = {
    update(content: string): void
    finish(content: string): Promise<boolean>
}

export class DingTalkStreamingCard implements DingTalkReplyCard {
    private readonly outTrackId = randomUUID()
    private readonly ready: Promise<boolean>
    private pending: string | null = null
    private progress: Promise<void> | null = null
    private lastFrameAt = 0
    private closed = false

    constructor(
        private readonly client: Pick<DingTalkMediaClient, 'callCard'>,
        target: DingTalkCardTarget,
        initialContent: string,
        private readonly canPublish: () => boolean
    ) {
        this.ready = this.open(target, initialContent).catch(() => false)
    }

    update(content: string): void {
        if (this.closed || !content.trim()) return
        this.pending = content
        this.scheduleProgress()
    }

    async finish(content: string): Promise<boolean> {
        if (this.closed) return false
        this.closed = true
        this.pending = null
        if (!await this.ready) return false
        await this.progress
        await this.waitForFrame()
        const allowedToStream = this.canPublish()
        const streamed = await this.stream(allowedToStream ? content : STOPPED, true).then(() => true, () => false)
        const allowedToFinalize = this.canPublish()
        const finalized = await this.setStatus('3', allowedToFinalize ? content : STOPPED).then(() => true, () => false)
        return allowedToFinalize && ((allowedToStream && streamed) || finalized)
    }

    private scheduleProgress(): void {
        if (this.closed || this.progress || !this.pending) return
        this.progress = (async () => {
            if (!await this.ready) {
                this.pending = null
                return
            }
            await this.waitForFrame()
            const text = this.pending
            this.pending = null
            if (text && !this.closed && this.canPublish()) await this.stream(text, false)
        })().catch(() => undefined).finally(() => {
            this.progress = null
            this.scheduleProgress()
        })
    }

    private async open(target: DingTalkCardTarget, initialContent: string): Promise<boolean> {
        if (!this.canPublish()) return false
        const { outTrackId } = this
        await this.client.callCard('/card/instances', 'POST', {
            outTrackId,
            cardTemplateId: TEMPLATE,
            callbackType: 'STREAM',
            cardData: cardData('2', initialContent),
            imGroupOpenSpaceModel: { supportForward: false },
            imRobotOpenSpaceModel: { supportForward: false }
        })
        if (!this.canPublish()) return false
        const { mode, targetId, robotCode } = target
        await this.client.callCard('/card/instances/deliver', 'POST', {
            outTrackId,
            userIdType: 1,
            ...(mode === 'group' ? {
                openSpaceId: `dtv1.card//IM_GROUP.${targetId}`,
                imGroupOpenDeliverModel: { robotCode }
            } : {
                openSpaceId: `dtv1.card//IM_ROBOT.${targetId}`,
                imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode, extension: { dynamicSummary: 'true' } }
            })
        })
        this.lastFrameAt = Date.now()
        await this.waitForFrame()
        if (this.canPublish()) await this.setStatus('2', initialContent).catch(() => undefined)
        this.lastFrameAt = Date.now()
        return true
    }

    private async waitForFrame(): Promise<void> {
        const delay = this.lastFrameAt + FRAME_INTERVAL_MS - Date.now()
        if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay))
    }

    private stream(content: string, isFinalize: boolean): Promise<void> {
        this.lastFrameAt = Date.now()
        return this.client.callCard('/card/streaming', 'PUT', {
            outTrackId: this.outTrackId,
            key: 'msgContent',
            guid: randomUUID(),
            content,
            isFull: true,
            isFinalize,
            isError: false
        })
    }

    private setStatus(flowStatus: '2' | '3', msgContent: string): Promise<void> {
        return this.client.callCard('/card/instances', 'PUT', {
            outTrackId: this.outTrackId,
            cardData: cardData(flowStatus, msgContent),
            ...(flowStatus === '2' ? {} : { cardUpdateOptions: { updateCardDataByKey: true } })
        })
    }
}
