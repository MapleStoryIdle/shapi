import { memoryWriteResult } from './memoryReviewId'
import { writeLabels } from './memoryReasons'
import { useTranslation } from '@/lib/use-translation'

// A suggestion is neither a durable save nor a task for the person chatting.
// Optional review stays in the owner's library, never in the transcript.
export default function MemorySaveResult({ result }: { result: unknown }) {
    const { locale } = useTranslation()
    const receipt = memoryWriteResult(result)
    if (!receipt || !('saved' in receipt) || !receipt.reason) return null
    return <p className="mx-3 mb-3 text-sm text-[var(--app-hint)]">{writeLabels(locale)[receipt.reason]}</p>
}
