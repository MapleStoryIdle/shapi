import { useEvolution, preferTemplate } from '@/lib/evolution'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Braces, Check, Copy, Folder, MoreHorizontal, Pencil, Pin, PinOff, Plus, Search, SquareTerminal, Trash2, type LucideIcon } from 'lucide-react'
import { PromptTemplateInputSchema, type PromptTemplate, type PromptTemplateInput } from '@hapi/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { BottomDrawer } from '@/components/ui/BottomDrawer'
import { Button } from '@/components/ui/button'
import { ChatDetailTabs } from '@/components/ui/ChatDetailTabs'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useMobileSheet } from '@/hooks/useMobileSheet'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import {
    fillPromptVariables, getPromptVariables, matchesPromptProject, promptTemplatesQueryKey, syncPromptTemplate, usePromptTemplates
} from './PromptLibraryData'

type Initial = 'list' | { saveText: string } | { template: PromptTemplate }
type Screen = { kind: 'list' }
    | { kind: 'editor'; template?: PromptTemplate; saveText?: string }
    | { kind: 'variables'; template: PromptTemplate }
type Filter = 'all' | 'project' | 'recent'
type Props = {
    api: ApiClient
    projectPath?: string
    initial: Initial
    onInsert?: (text: string) => void
    onTemplate?: (template: PromptTemplate) => void
    recipe?: string
    onClose: () => void
}

const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--app-link)]'
const fieldClass = 'ios-form-control w-full px-3 py-2 text-base'
const iconButton = `shrink-0 rounded-[var(--app-radius-control)] text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] ${focusRing}`

function getInitialScreen(initial: Initial): Screen {
    if (initial === 'list') return { kind: 'list' }
    if ('saveText' in initial) return { kind: 'editor', saveText: initial.saveText }
    return { kind: 'variables', template: initial.template }
}

export function PromptLibrary({ api, projectPath, initial, onInsert, onClose, onTemplate, recipe }: Props) {
    const { t } = useTranslation()
    const mobile = useMobileSheet()
    const client = useQueryClient()
    const id = useId()
    const [screen, setScreen] = useState(() => getInitialScreen(initial))
    const [opener] = useState(() => typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement : null)
    const inserted = useRef(false)
    const startedFromList = initial === 'list'
    const template = screen.kind === 'variables' ? screen.template : null
    const variableNames = template ? getPromptVariables(template.content) : []
    const directTemplate = template && variableNames.length === 0 ? template : null

    const { mutate: recordUse } = useMutation({
        mutationFn: (id: string) => api.usePromptTemplate(id),
        onSuccess: template => syncPromptTemplate(client, api, template),
    })
    const insert = useCallback((template: PromptTemplate, text: string) => {
        if (inserted.current) return
        inserted.current = true
        recordUse(template.id)
        onTemplate?.(template)
        onInsert?.(text)
    }, [onInsert, onTemplate, recordUse])
    useEffect(() => {
        if (directTemplate) insert(directTemplate, directTemplate.content)
    }, [directTemplate, insert])

    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState<Filter>('all')
    const [openMenu, setOpenMenu] = useState<string | null>(null)
    const [copied, setCopied] = useState<string | null>(null)
    const [deleting, setDeleting] = useState<PromptTemplate | null>(null)
    const [listError, setListError] = useState<'actionFailed' | 'copyFailed' | null>(null)
    const close = () => {
        onClose()
        // Switching a phone sheet to an input dialog can replace the node
        // carrying the initial Radix focus. Don't override the caller's focus.
        if (opener) requestAnimationFrame(() => {
            if (opener.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true })
        })
    }
    const back = () => startedFromList ? setScreen({ kind: 'list' }) : close()

    const query = usePromptTemplates(api, projectPath, screen.kind === 'list', search)
    const save = useMutation({
        mutationFn: ({ id, input }: { id?: string; input: PromptTemplateInput }) => id
            ? api.updatePromptTemplate(id, input)
            : api.createPromptTemplate(input),
        onSuccess: template => syncPromptTemplate(client, api, template),
    })
    const remove = useMutation({
        mutationFn: (id: string) => api.deletePromptTemplate(id),
        onSuccess: (_, removedId) => syncPromptTemplate(client, api, { removedId }),
    })

    const isList = screen.kind === 'list'
    const activeFilter = filter === 'project' && !projectPath ? 'all' : filter
    const learned = useEvolution().rules.find(r => r.domain === 'template')?.choice
    const templates = !search.trim() && activeFilter !== 'recent' ? preferTemplate(query.templates, learned) : query.templates
    const visible = templates.filter(item => activeFilter === 'all'
        || (activeFilter === 'project' ? matchesPromptProject(item, projectPath) : item.lastUsedAt !== null))
    if (activeFilter === 'recent') visible.sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))

    const searchField = useRef<HTMLInputElement>(null)
    useEffect(() => {
        if (!mobile && isList) searchField.current?.focus({ preventScroll: true })
    }, [isList, mobile])

    if (directTemplate) return null

    const useTemplate = (template: PromptTemplate) => {
        if (getPromptVariables(template.content).length) {
            setOpenMenu(null)
            setScreen({ kind: 'variables', template })
        } else insert(template, template.content)
    }
    const editTemplate = (template?: PromptTemplate) => {
        save.reset()
        setOpenMenu(null)
        setListError(null)
        setScreen({ kind: 'editor', template })
    }
    const togglePin = (template: PromptTemplate) => {
        const { id, title, content, projectPath, pinned } = template
        setListError(null)
        setOpenMenu(null)
        save.mutate({ id, input: { title, content, projectPath, pinned: !pinned } }, {
            onError: () => setListError('actionFailed'),
        })
    }
    const copy = async (template: PromptTemplate) => {
        setListError(null)
        try {
            await safeCopyToClipboard(template.content)
            setCopied(template.id)
        } catch {
            setListError('copyFailed')
        }
    }

    const title = screen.kind === 'editor'
        ? t(screen.template ? 'promptLibrary.edit' : 'promptLibrary.newTitle')
        : screen.kind === 'variables' ? screen.template.title : t('promptLibrary.title')
    const busy = save.isPending || remove.isPending
    const footer = !isList ? <div className="flex justify-end gap-2">
        <Button className="min-h-11" type="button" variant="secondary" onClick={back} disabled={busy}>{t('button.cancel')}</Button>
        <Button className="min-h-11" type="submit" form={id} disabled={busy}>
            {t(screen.kind === 'editor' ? 'button.save' : 'promptLibrary.insert')}
        </Button>
    </div> : undefined

    return <>
        <BottomDrawer open onOpenChange={open => { if (!open) close() }} title={title}
            desktopDialog inputDialog={!isList} density="compact" desktopClassName="max-w-lg"
            desktopHeight={isList ? 'min(32rem, 75dvh)' : undefined}
            bodyClassName={isList && !mobile ? 'flex flex-col' : undefined} footer={footer} busy={busy} testId="prompt-library">
            {isList ? <>
                <div className="mb-2 flex shrink-0 gap-2">
                    <label className="relative min-w-0 flex-1">
                        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--app-hint)]" />
                        <input ref={searchField} value={search} onChange={e => { setSearch(e.target.value); setOpenMenu(null) }}
                            type="search" className={cn(fieldClass, 'h-11 pl-9')} placeholder={t('promptLibrary.search')}
                            aria-label={t('promptLibrary.search')} data-drawer-initial-focus={mobile ? undefined : ''} />
                    </label>
                    <Button type="button" className="h-11 gap-1.5 px-3" onClick={() => editTemplate()}>
                        <Plus aria-hidden className="size-4" />{t('promptLibrary.new')}
                    </Button>
                </div>
                <div className="mb-2 shrink-0">
                    <ChatDetailTabs<Filter> idPrefix={id} label={t('promptLibrary.filter')} value={activeFilter}
                        onChange={next => { setFilter(next); setOpenMenu(null) }}
                        tabs={[
                            { value: 'all', label: t('promptLibrary.all') },
                            ...(projectPath ? [{ value: 'project' as const, label: t('promptLibrary.project') }] : []),
                            { value: 'recent', label: t('promptLibrary.recent') },
                        ]} />
                </div>
                <div role="tabpanel" id={`${id}-panel-${activeFilter}`} aria-labelledby={`${id}-tab-${activeFilter}`}
                    className={mobile ? undefined : 'min-h-0 flex-1 overflow-y-auto overscroll-contain'}>
                    {listError ? <p role="alert" className="px-2 py-2 text-sm text-[var(--app-danger)]">{t(`promptLibrary.${listError}`)}</p> : null}
                    {query.isError ? <div role="alert" className="flex items-center justify-between gap-2 px-2 py-2 text-sm">
                        <span className="text-[var(--app-danger)]">{t('promptLibrary.loadFailed')}</span>
                        <Button type="button" variant="secondary" size="sm" onClick={() => {
                            void client.refetchQueries({ queryKey: promptTemplatesQueryKey(api), exact: true })
                        }}>{t('promptLibrary.retry')}</Button>
                    </div> : null}
                    {recipe && !search.trim() && activeFilter !== 'recent' && onInsert && <button type="button"
                        className="w-full px-4 py-3 text-left text-sm text-[var(--app-link)]"
                        onClick={() => onInsert(recipe)}>{recipe}</button>}
                    {visible.length ? <ul className="divide-y divide-[var(--app-divider)]">
                        {visible.map(item => <PromptLibraryRow key={item.id} template={item}
                            open={item.id === openMenu} copied={item.id === copied} busy={busy}
                            onToggle={() => { setOpenMenu(current => current === item.id ? null : item.id); setCopied(null) }}
                            onInsert={() => onInsert ? useTemplate(item) : editTemplate(item)} onEdit={() => editTemplate(item)} onCopy={() => void copy(item)}
                            onPin={() => togglePin(item)} onDelete={() => setDeleting(item)} />)}
                    </ul> : !query.isError ? <p role="status" className="py-10 text-center text-sm text-[var(--app-hint)]">
                        {t(query.isLoading ? 'loading' : search.trim() ? 'promptLibrary.noMatches'
                            : activeFilter === 'recent' ? 'promptLibrary.noRecent' : 'promptLibrary.empty')}
                    </p> : null}
                </div>
            </> : screen.kind === 'editor' ? <PromptLibraryEditor id={id} projectPath={projectPath} template={screen.template}
                saveText={screen.saveText} mobile={mobile} busy={busy} error={save.isError}
                onSave={input => save.mutate({ id: screen.template?.id, input }, { onSuccess: () => {
                    setFilter('all')
                    setSearch('')
                    back()
                } })} />
                : <PromptLibraryVariables id={id} names={variableNames} mobile={mobile}
                    onInsert={values => insert(screen.template, fillPromptVariables(screen.template.content, values))} />}
        </BottomDrawer>
        {deleting ? <ConfirmDialog isOpen onClose={() => { if (!remove.isPending) setDeleting(null) }}
            title={t('promptLibrary.deleteTitle')} description={deleting.title} confirmLabel={t('promptLibrary.delete')}
            confirmingLabel={t('promptLibrary.deleting')} isPending={remove.isPending} destructive
            onConfirm={async () => {
                try {
                    await remove.mutateAsync(deleting.id)
                    setOpenMenu(null)
                    setDeleting(null)
                } catch {
                    throw new Error(t('promptLibrary.actionFailed'))
                }
            }} /> : null}
    </>
}

function PromptLibraryRow({ template, open, copied, busy, onToggle, onInsert, onEdit, onCopy, onPin, onDelete }: {
    template: PromptTemplate
    open: boolean
    copied: boolean
    busy: boolean
    onToggle: () => void
    onInsert: () => void
    onEdit: () => void
    onCopy: () => void
    onPin: () => void
    onDelete: () => void
}) {
    const { t } = useTranslation()
    const id = useId()
    const trigger = useRef<HTMLButtonElement>(null)
    const Icon = template.pinned ? Pin : SquareTerminal
    const preview = template.content.replace(/\s+/g, ' ').trim().replace(/^(.{180}).+$/u, '$1…')
    return <li>
        <div className="flex min-w-0 items-center">
            <button className={cn('flex min-w-0 flex-1 items-center gap-3 rounded-[var(--app-radius-control)] px-2 py-2.5 text-left hover:bg-[var(--app-subtle-bg)]', focusRing)}
                aria-labelledby={`${id}-title`} aria-describedby={`${id}-preview`} type="button" onClick={onInsert} disabled={busy}>
                <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-[var(--app-radius-control)] border border-[var(--app-divider)]',
                    template.pinned ? 'text-[var(--app-link)]' : 'text-[var(--app-hint)]')}>
                    <Icon aria-hidden className="size-4" />
                </span>
                <span className="min-w-0">
                    <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                        <span className="truncate" id={`${id}-title`}>{template.title}</span>
                        {template.projectPath !== null ? <Folder aria-label={t('promptLibrary.project')} className="size-3.5 shrink-0 text-[var(--app-hint)]" /> : null}
                    </span>
                    <span id={`${id}-preview`} className="block truncate font-mono text-xs leading-5 text-[var(--app-hint)]">
                        {preview}
                    </span>
                </span>
            </button>
            <button ref={trigger} type="button" className={cn(iconButton, 'grid size-11 place-items-center', open && 'bg-[var(--app-subtle-bg)]')}
                aria-label={t('promptLibrary.menu', { title: template.title })} aria-expanded={open} aria-controls={open ? id : undefined}
                disabled={busy} onClick={onToggle}>
                <MoreHorizontal aria-hidden className="size-5" />
            </button>
        </div>
        {open ? <div id={id} className="mb-2 flex flex-wrap gap-1 rounded-[var(--app-radius-control)] bg-[var(--app-subtle-bg)] p-1">
            <PromptLibraryAction icon={Pencil} onClick={onEdit} disabled={busy}>{t('promptLibrary.editAction')}</PromptLibraryAction>
            <PromptLibraryAction icon={copied ? Check : Copy} onClick={onCopy} disabled={busy}>
                <span aria-live="polite">{t(copied ? 'button.copied' : 'button.copy')}</span>
            </PromptLibraryAction>
            <PromptLibraryAction icon={template.pinned ? PinOff : Pin} onClick={() => { trigger.current?.focus(); onPin() }} disabled={busy}>
                {t(template.pinned ? 'promptLibrary.unpin' : 'promptLibrary.pin')}
            </PromptLibraryAction>
            <PromptLibraryAction icon={Trash2} onClick={onDelete} disabled={busy} destructive>{t('promptLibrary.delete')}</PromptLibraryAction>
        </div> : null}
    </li>
}

function PromptLibraryAction({ icon: Icon, onClick, disabled, destructive, children }: {
    icon: LucideIcon
    onClick: () => void
    disabled: boolean
    destructive?: boolean
    children: ReactNode
}) {
    return <button type="button" onClick={onClick} disabled={disabled}
        className={cn('flex min-h-11 items-center gap-1.5 rounded-[var(--app-radius-control)] px-2 text-sm hover:bg-[var(--app-dialog-bg)] disabled:opacity-50',
            focusRing, destructive && 'text-[var(--app-danger)]')}>
        <Icon aria-hidden className="size-4" />{children}
    </button>
}

function PromptLibraryEditor({ id, projectPath, template, saveText, mobile, busy, error, onSave }: {
    id: string
    projectPath?: string
    template?: PromptTemplate
    saveText?: string
    mobile: boolean
    busy: boolean
    error: boolean
    onSave: (input: PromptTemplateInput) => void
}) {
    const { t } = useTranslation()
    const [title, setTitle] = useState(template?.title ?? '')
    const [content, setContent] = useState(template?.content ?? saveText ?? '')
    const [projectScoped, setProjectScoped] = useState(template?.projectPath != null)
    const [invalid, setInvalid] = useState(false)
    const titleField = useRef<HTMLInputElement>(null)
    useEffect(() => {
        if (!mobile) titleField.current?.focus({ preventScroll: true })
    }, [mobile])
    const submit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        if (busy) return
        const result = PromptTemplateInputSchema.safeParse({
            title, content, projectPath: projectScoped ? projectPath ?? null : null, pinned: template?.pinned ?? false,
        })
        setInvalid(!result.success)
        if (result.success) onSave(result.data)
    }

    return <form id={id} onSubmit={submit} className="space-y-3">
        <label className="block space-y-1 text-sm font-medium">
            <span>{t('promptLibrary.name')}</span>
            <input ref={titleField} className={cn(fieldClass, 'h-11')} value={title} onChange={event => { setTitle(event.target.value); setInvalid(false) }}
                maxLength={120} required disabled={busy} data-drawer-initial-focus={mobile ? undefined : ''} />
        </label>
        <label className="block space-y-1 text-sm font-medium">
            <span>{t('promptLibrary.content')}</span>
            <textarea className={cn(fieldClass, 'block min-h-28 resize-y')} value={content}
                onChange={event => { setContent(event.target.value); setInvalid(false) }} rows={5} maxLength={16_000}
                required disabled={busy} aria-describedby={`${id}-hint`} />
        </label>
        <p id={`${id}-hint`} className="flex items-start gap-1.5 text-xs leading-5 text-[var(--app-hint)]">
            <Braces aria-hidden className="mt-0.5 size-4 shrink-0" />{t('promptLibrary.variableHint')}
        </p>
        {projectPath ? <label className="block space-y-1 text-sm font-medium">
            <span>{t('promptLibrary.scope')}</span>
            <select className={cn(fieldClass, 'h-11')} disabled={busy} value={projectScoped ? 'project' : 'global'}
                onChange={event => setProjectScoped(event.target.value === 'project')}>
                <option value="global">{t('promptLibrary.global')}</option>
                <option value="project">{t('promptLibrary.project')}</option>
            </select>
        </label> : null}
        {error || invalid ? <p role="alert" className="text-sm text-[var(--app-danger)]">
            {t(invalid ? 'promptLibrary.invalid' : 'promptLibrary.actionFailed')}
        </p> : null}
    </form>
}

function PromptLibraryVariables({ id, names, mobile, onInsert }: {
    id: string
    names: string[]
    mobile: boolean
    onInsert: (values: ReadonlyMap<string, string>) => void
}) {
    const [values, setValues] = useState<ReadonlyMap<string, string>>(new Map())
    const firstField = useRef<HTMLTextAreaElement>(null)
    useEffect(() => {
        if (!mobile) firstField.current?.focus({ preventScroll: true })
    }, [mobile])

    return <form id={id} className="space-y-3" onSubmit={event => { event.preventDefault(); onInsert(values) }}>
        {names.map((name, index) => <label key={name} className="block space-y-1 text-sm">
            <span className="block break-words font-mono font-medium">{name}</span>
            <textarea ref={index === 0 ? firstField : undefined} className={cn(fieldClass, 'block min-h-11 resize-y')}
                rows={2} value={values.get(name) ?? ''} required data-drawer-initial-focus={mobile || index !== 0 ? undefined : ''}
                onChange={event => setValues(new Map(values).set(name, event.target.value))} />
        </label>)}
    </form>
}
