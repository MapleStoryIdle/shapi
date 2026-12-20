import { ChevronDown } from 'lucide-react'
import { getFontScaleOptions, useSessionListFontScale } from '@/hooks/useFontScale'
import { useTranslation } from '@/lib/use-translation'

const options = getFontScaleOptions()

export function SessionListFontSize() {
    const { t } = useTranslation()
    const { scale, setScale } = useSessionListFontScale()

    return (
        <label className="relative flex min-h-11 items-center justify-between gap-3 px-4 py-2 hover:bg-[var(--app-subtle-bg)] focus-within:ring-2 focus-within:ring-inset focus-within:ring-[var(--app-link)]">
            <span className="text-[var(--app-fg)]">{t('settings.display.sessionListFontSize')}</span>
            <span aria-hidden className="flex items-center gap-1.5 text-sm text-[var(--app-hint)]">
                {options.find(option => option.value === scale)?.label}
                <ChevronDown className="size-4" />
            </span>
            <select
                className="absolute inset-0 h-full w-full cursor-pointer text-base opacity-0"
                value={scale}
                onChange={event => {
                    const selected = options.find(option => option.value === Number(event.target.value))
                    if (selected) setScale(selected.value)
                }}
            >
                {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
        </label>
    )
}
