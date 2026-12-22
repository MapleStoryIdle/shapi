import { splitMemoryReference } from '@hapi/protocol/memoryReference'
import type { ChatBlock, UserTextBlock } from '@/chat/types'
import { formatQuestionAnswerText, parseUserMessageQuestionReply } from '@/chat/questionAnswers'

export type ConversationOutlineItem = {
    id: string
    targetMessageId: string
    kind: 'user'
    label: string
    createdAt: number
}

const MAX_OUTLINE_LABEL_LENGTH = 96

function collapseWhitespace(value: string): string {
    return value.replace(/\s+/g, ' ').trim()
}

export function truncateOutlineLabel(value: string, maxLength = MAX_OUTLINE_LABEL_LENGTH): string {
    const normalized = collapseWhitespace(value)
    if (normalized.length <= maxLength) {
        return normalized
    }
    return `${normalized.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`
}

function readablePrompt(text: string): string {
    const body = splitMemoryReference(text)?.body ?? text
    const questionAnswer = parseUserMessageQuestionReply(body)
    return questionAnswer ? formatQuestionAnswerText(questionAnswer) : body
}

function userBlockToOutlineItem(block: UserTextBlock): ConversationOutlineItem {
    const label = truncateOutlineLabel(readablePrompt(block.text)) || 'Empty message'
    return {
        id: `outline:user-text:${block.id}`,
        targetMessageId: `user-text:${block.id}`,
        kind: 'user',
        label,
        createdAt: block.createdAt
    }
}

export function isLocatableOutlineBlock(block: ChatBlock): block is UserTextBlock {
    return block.kind === 'user-text'
        && !(block.invokedAt === null && block.status !== 'failed')
}

export const PROMPTS_PER_PAGE = 5

// The index contains references only. Do not read or format any text while
// scrolling the thread. A page boundary is exclusive in either direction.
export function promptPage(
    prompts: readonly UserTextBlock[],
    anchorId?: string,
    direction?: 'older' | 'newer'
): UserTextBlock[] {
    const index = anchorId === undefined ? -1 : prompts.findIndex(prompt => prompt.id === anchorId)
    const size = PROMPTS_PER_PAGE
    if (direction === 'older') {
        const end = index < 0 ? prompts.length : index
        return prompts.slice(Math.max(0, end - size), end).reverse()
    }
    if (direction === 'newer') return prompts.slice(index + 1, index + 1 + size).reverse()
    const start = Math.max(0, Math.min(index - Math.floor(size / 2), prompts.length - size))
    return prompts.slice(start, start + size).reverse()
}

export function promptPreview(block: UserTextBlock, codeLabel: string) {
    let imagePaths = 0
    // Limit work on pasted logs/code. Native image prompts can carry a
    // temporary blob path instead of structured attachment metadata.
    const text = readablePrompt(block.text).slice(0, 2048)
        .replace(/```[\s\S]*?(?:```|$)/g, () => ` [${codeLabel}] `)
        .replace(/@\/\S*?\/hapi-blobs\/\S+?\.(?:png|jpe?g|webp|gif|heic)(?=\s|$)/gi, () => {
            imagePaths++
            return ' '
        })
        .replace(/(^|\s)@?(?:[A-Za-z]:)?[/\\][^\s]{28,}[/\\]([^\s/\\]+)/g, '$1…/$2')
    const attachments = block.attachments ?? []
    const images = attachments.filter(file => file.mimeType.startsWith('image/')).length
    return { label: truncateOutlineLabel(text), images: Math.max(images, imagePaths), files: attachments.length - images }
}

export function buildConversationOutline(blocks: readonly ChatBlock[]): ConversationOutlineItem[] {
    const items: ConversationOutlineItem[] = []

    for (const block of blocks) {
        if (isLocatableOutlineBlock(block)) {
            items.push(userBlockToOutlineItem(block))
        }
    }

    return items
}

export function getConversationMessageAnchorId(messageId: string): string {
    return `hapi-message-${messageId}`
}
