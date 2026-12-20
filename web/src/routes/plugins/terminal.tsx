import { SquareTerminal } from 'lucide-react'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { PluginPage, PluginRow, pluginPanel } from '@/components/PluginLayout'
import { getTerminalFontSizeOptions, useTerminalFontSize } from '@/hooks/useTerminalFontSize'
import { useLocalPluginEnabled } from '@/hooks/useLocalPluginEnabled'
import { getTerminalToolDisplayModeOptions, useTerminalToolDisplayMode } from '@/hooks/useTerminalToolDisplayMode'
import { useTranslation } from '@/lib/use-translation'

export default function TerminalPluginPage() {
    const { t } = useTranslation()
    const goBack = useAppGoBack()
    const plugin = useLocalPluginEnabled('terminal')
    const { terminalFontSize, setTerminalFontSize } = useTerminalFontSize()
    const { terminalToolDisplayMode, setTerminalToolDisplayMode } = useTerminalToolDisplayMode()

    return <PluginPage title={t('plugins.terminal.title')} onBack={goBack}>
        <section className={pluginPanel + ' overflow-hidden'}>
            <PluginRow icon={SquareTerminal} title={t('plugins.terminal.enabled')}
                toggle={{ label: t('plugins.terminal.toggle'), checked: plugin.enabled, onChange: plugin.setEnabled }} />
            <label className="flex min-h-14 items-center justify-between gap-3 border-t border-[var(--app-divider)] px-4 py-3">
                <span className="text-[15px]">{t('settings.display.terminalFontSize')}</span>
                <select
                    aria-label={t('settings.display.terminalFontSize')}
                    value={terminalFontSize}
                    onChange={(event) => setTerminalFontSize(Number(event.target.value) as Parameters<typeof setTerminalFontSize>[0])}
                    className="min-h-9 max-w-[55%] rounded-[10px] border-0 bg-[var(--app-subtle-bg)] px-3 text-right text-[15px] text-[var(--app-link)] outline-none"
                >
                    {getTerminalFontSizeOptions().map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
            </label>
            <label className="flex min-h-14 items-center justify-between gap-3 border-t border-[var(--app-divider)] px-4 py-3">
                <span className="text-[15px]">{t('settings.chat.terminalToolDisplay')}</span>
                <select
                    aria-label={t('settings.chat.terminalToolDisplay')}
                    value={terminalToolDisplayMode}
                    onChange={(event) => setTerminalToolDisplayMode(event.target.value as Parameters<typeof setTerminalToolDisplayMode>[0])}
                    className="min-h-9 max-w-[55%] rounded-[10px] border-0 bg-[var(--app-subtle-bg)] px-3 text-right text-[15px] text-[var(--app-link)] outline-none"
                >
                    {getTerminalToolDisplayModeOptions().map((option) => <option key={option.value} value={option.value}>{t(option.labelKey)}</option>)}
                </select>
            </label>
        </section>
    </PluginPage>
}
