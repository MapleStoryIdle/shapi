import { Link } from '@tanstack/react-router'
import { Settings } from 'lucide-react'
import { useTranslation } from '@/lib/use-translation'

export function GrowthSettingsLink() {
    const { t } = useTranslation()
    const title = t('growth.settings')
    return <Link to="/growth/settings" title={title} aria-label={title}
        className="grid size-11 place-items-center rounded-full text-[var(--app-link)] hover:bg-[var(--app-secondary-bg)] focus-visible:outline-2 focus-visible:outline-[var(--app-link)]">
        <Settings size={20} aria-hidden />
    </Link>
}
