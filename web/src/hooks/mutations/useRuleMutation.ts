import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/api/client'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

export function useRuleMutation(key: string[]) {
    const client = useQueryClient()
    return useMutation({
        mutationFn: (fn: () => Promise<unknown>) => fn(),
        onSuccess: () => client.invalidateQueries({ queryKey: key })
    })
}

export function usePreviewRule() {
    const { api } = useAppContext()
    return useMutation({ mutationFn: (args: Parameters<typeof api.previewRule>) => api.previewRule(...args) })
}

export function useRuleError(error: unknown) {
    const { t } = useTranslation()
    if (!error) return null
    const code = error instanceof ApiError ? error.code : undefined
    if (code === 'limit' || code === 'duplicate') return t('rules.' + code)
    return t(code === 'source' ? 'automation.sourceChanged' : 'automation.error')
}
