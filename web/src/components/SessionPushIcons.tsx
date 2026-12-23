import type { ComponentPropsWithoutRef } from 'react'
import type { SessionSummary } from '@/types/api'
import { useTranslation } from '@/lib/use-translation'
import { BotDeliveryIcon } from './AssistantChat/BotDeliveryIcon'

export function SessionPushIcons({ channels, ...props }: ComponentPropsWithoutRef<'span'> & {
    channels: NonNullable<SessionSummary['pushChannels']>
}) {
    const { t } = useTranslation()
    const label = channels.map(channel => t(`session.${channel}.title`)).join(' · ')
    return (
        <span {...props} className="inline-flex shrink-0 items-center gap-0.5" role="img" aria-label={label} title={label}>
            {channels.map(channel => <BotDeliveryIcon key={channel} channel={channel} />)}
        </span>
    )
}
