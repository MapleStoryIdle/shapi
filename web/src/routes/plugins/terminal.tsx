import { FormSelect } from '@/components/ui/FormControls'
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
                <span className="w-[55%] min-w-0"><FormSelect
                    aria-label={t('settings.display.terminalFontSize')}
                    value={terminalFontSize}
                    onChange={(event) => setTerminalFontSize(Number(event.target.value) as Parameters<typeof setTerminalFontSize>[0])}
                >
                    {getTerminalFontSizeOptions().map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </FormSelect></span>
            </label>
            <label className="flex min-h-14 items-center justify-between gap-3 border-t border-[var(--app-divider)] px-4 py-3">
                <span className="text-[15px]">{t('settings.chat.terminalToolDisplay')}</span>
                <span className="w-[55%] min-w-0"><FormSelect
                    aria-label={t('settings.chat.terminalToolDisplay')}
                    value={terminalToolDisplayMode}
                    onChange={(event) => setTerminalToolDisplayMode(event.target.value as Parameters<typeof setTerminalToolDisplayMode>[0])}
                >
                    {getTerminalToolDisplayModeOptions().map((option) => <option key={option.value} value={option.value}>{t(option.labelKey)}</option>)}
                </FormSelect></span>
            </label>
            <pre aria-hidden className="mx-4 mb-4 overflow-hidden rounded-lg bg-[var(--app-secondary-bg)] p-3 font-mono"
                style={{ fontSize: terminalFontSize }}><span className="text-[var(--app-link)]">$ </span>echo SHAPI{'\n'}SHAPI</pre>
        </section>
    </PluginPage>
}
