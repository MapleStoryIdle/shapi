import { isTemporaryFilePath } from '@hapi/protocol/temporaryFiles'

const FILE_PATH_HREF_PREFIX = 'hapi-file:'

// Consume an absolute token as a whole: ".git" can be a parent directory,
// not the extension at which the file path ends.
const PATH_PATTERN = /(?:(?:[A-Za-z]:[\\/]|\/)[^\s`"'<>，。；：！？、,;|]+|(?:\.\/|[A-Za-z0-9_.-]+\/)[^\s`"\'<>]*?\.(?:[A-Za-z0-9]{1,12}|lock)(?::\d+(?:-\d+|:\d+)?|#L\d+(?:-L?\d+)?)?|(?:[A-Za-z0-9_.-]+\.(?:[A-Za-z0-9]{1,12}|lock))(?::\d+(?:-\d+|:\d+)?|#L\d+(?:-L?\d+)?)?)/g

const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?'])
const COMMON_FILE_EXTENSIONS = new Set([
    'avif', 'bmp', 'c', 'cjs', 'cpp', 'css', 'csv', 'doc', 'docx', 'gif', 'go', 'h', 'hpp', 'html', 'ico', 'java',
    'jpeg', 'jpg', 'js', 'json', 'jsx', 'kt', 'lock', 'md', 'mdx', 'mjs', 'odp', 'ods', 'odt', 'pdf', 'png',
    'ppt', 'pptx', 'py', 'rs', 'rtf', 'markdown', 'scss', 'sh', 'sql', 'svg', 'swift', 'toml', 'ts', 'tsv',
    'tsx', 'txt', 'vue', 'webp', 'xls', 'xlsx', 'xml', 'yaml', 'yml', 'zsh'
])

export type FilePathLinkTarget = {
    path: string
    line?: number
    lineEnd?: number
    column?: number
    anchor?: string
}

export type FilePathLinkOptions = {
    /**
     * The current session workspace. Absolute paths require this boundary,
     * except explicitly supported POSIX temporary files.
     */
    workspacePath?: string | null
}

export type SameOriginFileUrlOptions = FilePathLinkOptions & {
    origin?: string | null
}

type MarkdownNode = {
    type?: string
    value?: string
    url?: string
    title?: string | null
    children?: MarkdownNode[]
}

function createFileHref(target: FilePathLinkTarget): string {
    const params = new URLSearchParams()
    if (target.line !== undefined) {
        params.set('line', String(target.line))
    }
    if (target.lineEnd !== undefined) {
        params.set('lineEnd', String(target.lineEnd))
    }
    if (target.column !== undefined) {
        params.set('column', String(target.column))
    }
    if (target.anchor) params.set('anchor', target.anchor)
    const suffix = params.toString()
    return `${FILE_PATH_HREF_PREFIX}${encodeURIComponent(target.path)}${suffix ? `?${suffix}` : ''}`
}

function parsePositiveInt(value: string | null): number | undefined {
    if (!value) return undefined
    if (!/^\d+$/.test(value)) return undefined
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined
}

function decodeHrefPath(value: string): string | null {
    try {
        return decodeURIComponent(value)
    } catch {
        return null
    }
}

export function decodeFilePathLinkHref(href: string): FilePathLinkTarget | null {
    if (!href.startsWith(FILE_PATH_HREF_PREFIX)) return null
    const payload = href.slice(FILE_PATH_HREF_PREFIX.length)
    const queryIndex = payload.indexOf('?')
    const encodedPath = queryIndex >= 0 ? payload.slice(0, queryIndex) : payload
    const query = queryIndex >= 0 ? payload.slice(queryIndex + 1) : ''
    try {
        const path = decodeURIComponent(encodedPath)
        if (!path) return null
        const params = new URLSearchParams(query)
        const line = parsePositiveInt(params.get('line'))
        const lineEnd = parsePositiveInt(params.get('lineEnd'))
        const column = parsePositiveInt(params.get('column'))
        const anchor = normalizeFileAnchor(params.get('anchor'))
        return {
            path,
            ...(line !== undefined ? { line } : {}),
            ...(lineEnd !== undefined && lineEnd !== line ? { lineEnd } : {}),
            ...(column !== undefined ? { column } : {}),
            ...(anchor ? { anchor } : {})
        }
    } catch {
        return null
    }
}

export function decodeFilePathHref(href: string): string | null {
    return decodeFilePathLinkHref(href)?.path ?? null
}

function splitTrailingPunctuation(value: string): { path: string; trailing: string } {
    let path = value
    let trailing = ''

    while (path.length > 0) {
        const last = path[path.length - 1]
        if (TRAILING_PUNCTUATION.has(last)) {
            trailing = last + trailing
            path = path.slice(0, -1)
            continue
        }
        if (last === ')' && path.split('(').length <= path.split(')').length) {
            trailing = last + trailing
            path = path.slice(0, -1)
            continue
        }
        if (last === ']' || last === '}') {
            trailing = last + trailing
            path = path.slice(0, -1)
            continue
        }
        break
    }

    return { path, trailing }
}

function stripLineSuffix(value: string): string {
    return value.replace(/:\d+(?:-\d+|:\d+)?$/, '')
}

function parseLineTarget(value: string): FilePathLinkTarget {
    const match = value.match(/^(.*?):(\d+)(?:(?:-(\d+))|(?::(\d+)))?$/)
    if (!match) return { path: value }
    const line = parsePositiveInt(match[2] ?? null)
    const lineEnd = parsePositiveInt(match[3] ?? null)
    const column = parsePositiveInt(match[4] ?? null)
    return {
        path: match[1] ?? value,
        ...(line !== undefined ? { line } : {}),
        ...(lineEnd !== undefined && lineEnd !== line ? { lineEnd } : {}),
        ...(column !== undefined ? { column } : {})
    }
}

function hasKnownFileExtension(value: string): boolean {
    const path = stripLineSuffix(value).toLowerCase()
    const ext = path.slice(path.lastIndexOf('.') + 1)
    return COMMON_FILE_EXTENSIONS.has(ext)
}

function hasUrlScheme(value: string): boolean {
    return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
}

/**
 * A drive-root path has exactly one leading forward slash, or a backslash.
 * `x://…` / `c://…` are URL schemes, not Windows paths.
 */
export function isWindowsDriveRootPath(value: string): boolean {
    return /^[A-Za-z]:(?:\\|\/(?!\/))/.test(value)
}

function isUnsupportedNetworkPath(value: string): boolean {
    // Keep protocol-relative URLs and UNC shares on the normal web-link path:
    // neither has a session-safe local workspace-root mapping.
    return value.startsWith('//') || value.startsWith('\\\\')
}

function hasPathTraversal(value: string): boolean {
    return value.split(/[\\/]/).some((segment) => segment === '..')
}

type NormalizedAbsolutePath = {
    kind: 'posix' | 'windows'
    value: string
}

function normalizePathSegments(value: string, separator: RegExp): string[] | null {
    const segments: string[] = []
    for (const segment of value.split(separator)) {
        if (!segment || segment === '.') continue
        if (segment === '..') return null
        segments.push(segment)
    }
    return segments
}

function normalizeAbsolutePath(value: string): NormalizedAbsolutePath | null {
    if (isWindowsDriveRootPath(value)) {
        const segments = normalizePathSegments(value.slice(3), /[\\/]/)
        if (!segments) return null
        const drive = value.slice(0, 2).toLowerCase()
        return {
            kind: 'windows',
            value: segments.length > 0 ? `${drive}/${segments.join('/')}`.toLowerCase() : `${drive}/`
        }
    }

    if (!value.startsWith('/') || isUnsupportedNetworkPath(value)) {
        return null
    }

    const segments = normalizePathSegments(value, /\//)
    if (!segments) return null
    return {
        kind: 'posix',
        value: segments.length > 0 ? `/${segments.join('/')}` : '/'
    }
}

function isReadableAbsolutePath(path: string, workspacePath: string | null | undefined): boolean {
    if (isTemporaryFilePath(path)) return true
    const target = normalizeAbsolutePath(path)
    const workspace = workspacePath ? normalizeAbsolutePath(workspacePath) : null
    if (!target || !workspace || target.kind !== workspace.kind) return false
    if (target.value === workspace.value) return true
    return target.value.startsWith(workspace.value.endsWith('/') ? workspace.value : `${workspace.value}/`)
}

type ParsedFilePathHref = {
    target: FilePathLinkTarget
    isAbsolute: boolean
    hasTraversal: boolean
}

function classifyFilePath(path: string): Pick<ParsedFilePathHref, 'isAbsolute' | 'hasTraversal'> | null {
    const windowsDrivePath = isWindowsDriveRootPath(path)
    if (
        !path
        || path.length < 3
        || (!windowsDrivePath && hasUrlScheme(path))
        || path.startsWith('~/')
        || isUnsupportedNetworkPath(path)
    ) {
        return null
    }

    const isAbsolute = path.startsWith('/') || windowsDrivePath
    const hasTraversal = hasPathTraversal(path)
    if (!isAbsolute && (hasTraversal || path.includes('\\'))) {
        return null
    }

    return { isAbsolute, hasTraversal }
}

export function normalizeFileAnchor(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value)
        ? value
        : undefined
}

function parseFileFragment(fragment: string): Omit<FilePathLinkTarget, 'path'> {
    const target = normalizeFileAnchor(decodeHrefPath(fragment))
    if (!target) return {}
    const coordinate = /^L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(target)
    const line = parsePositiveInt(coordinate?.[1] ?? null)
    if (line === undefined) return { anchor: target }
    const column = parsePositiveInt(coordinate?.[2] ?? null)
    const lineEnd = parsePositiveInt(coordinate?.[3] ?? null)
    return {
        line,
        ...(lineEnd !== undefined && lineEnd !== line ? { lineEnd } : {}),
        ...(column !== undefined ? { column } : {})
    }
}

function parseFilePathHref(href: string, allowExtensionlessAbsolute = false, documentPath?: string): ParsedFilePathHref | null {
    const trimmedHref = href.trim()
    const hashIndex = trimmedHref.indexOf('#')
    const rawPath = hashIndex === -1 ? trimmedHref : trimmedHref.slice(0, hashIndex)
    const fragment = hashIndex === -1 ? {} : parseFileFragment(trimmedHref.slice(hashIndex + 1))
    if (rawPath.includes('?') || (!rawPath && (!documentPath || !Object.keys(fragment).length))) return null

    const decoded = rawPath ? decodeHrefPath(rawPath) : documentPath
    if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded)) return null
    const direct = rawPath ? parseLineTarget(decoded) : { path: decoded }
    let path = direct.path
    if (rawPath && documentPath && !path.startsWith('/') && !isWindowsDriveRootPath(path)
        && !hasUrlScheme(path) && !path.startsWith('~') && !isUnsupportedNetworkPath(path)) {
        path = resolveDocumentRelativePath(documentPath, path) ?? ''
        if (!path) return null
    }
    const classified = classifyFilePath(path)
    if (!classified) return null
    if (!hasKnownFileExtension(path) && !(allowExtensionlessAbsolute && classified.isAbsolute)) return null
    return { target: { ...direct, path, ...fragment }, ...classified }
}

/** Resolve a document-relative path without letting it leave the current workspace. */
function resolveDocumentRelativePath(documentPath: string, relative: string): string | null {
    const windows = isWindowsDriveRootPath(documentPath)
    if (!windows && relative.includes('\\')) return null
    const separator = windows ? /[\\/]/ : /\//
    const prefix = windows ? documentPath.slice(0, 2) + '/' : documentPath.startsWith('/') ? '/' : ''
    const directory = documentPath.slice(windows ? 2 : 0).split(separator).filter(Boolean).slice(0, -1)
    for (const segment of relative.split(separator)) {
        if (!segment || segment === '.') continue
        if (segment === '..') {
            if (!directory.length) return null
            directory.pop()
        } else directory.push(segment)
    }
    return prefix + directory.join('/')
}

type SafeProtocolFilePath = {
    isAbsolute: boolean
}

function classifyProtocolFilePath(path: string): SafeProtocolFilePath | null {
    const windowsDrivePath = isWindowsDriveRootPath(path)
    if (
        !path
        || /[\0]/.test(path)
        || (!windowsDrivePath && hasUrlScheme(path))
        || path === '~'
        || path.startsWith('~/')
        || path.startsWith('~\\')
        || path.startsWith('\\')
        || isUnsupportedNetworkPath(path)
        || hasPathTraversal(path)
    ) {
        return null
    }

    return { isAbsolute: path.startsWith('/') || windowsDrivePath }
}

/**
 * Parses an absolute POSIX or Windows file-looking Markdown href without
 * deciding whether the current session is allowed to open it.
 */
function sharesFilesystemParent(path: string, workspacePath: string | null | undefined): boolean {
    const target = normalizeAbsolutePath(path)
    const workspace = workspacePath ? normalizeAbsolutePath(workspacePath) : null
    if (!target || !workspace || target.kind !== workspace.kind) return false
    const targetParts = target.value.split('/').filter(Boolean)
    const workspaceParts = workspace.value.split('/').filter(Boolean)
    let sharedParts = 0
    while (sharedParts < targetParts.length && targetParts[sharedParts] === workspaceParts[sharedParts]) {
        sharedParts++
    }
    // A shared filesystem parent (for example /Users/example or C:/repo) is
    // stronger evidence than a filename extension; it also covers dotfiles
    // and short-lived extensionless state files in sibling worktrees.
    return sharedParts >= 2 && targetParts.length >= 3
}

export function parseAbsoluteFilePathHref(
    href: string,
    options: FilePathLinkOptions = {}
): FilePathLinkTarget | null {
    const parsed = parseFilePathHref(href, true)
    if (!parsed?.isAbsolute) return null
    return hasKnownFileExtension(parsed.target.path) || sharesFilesystemParent(parsed.target.path, options.workspacePath)
        ? parsed.target
        : null
}

/** Recover filesystem links that a browser serialized as this Hub's URL. */
export function parseSameOriginAbsoluteFileUrl(
    href: string,
    options: SameOriginFileUrlOptions = {}
): FilePathLinkTarget | null {
    if (!options.origin) return null
    let url: URL
    try {
        url = new URL(href)
    } catch {
        return null
    }
    if (url.origin !== options.origin || url.search || url.username || url.password) return null
    const target = parseAbsoluteFilePathHref(url.pathname + url.hash, options)
    return target && sharesFilesystemParent(target.path, options.workspacePath) ? target : null
}

/**
 * Validates an already-decoded hapi-file target before it reaches a session
 * file viewer. Unlike Markdown href detection, this does not require a known
 * extension so legitimate protocol links such as `Makefile` remain usable.
 */
export function isProjectFilePathTarget(
    target: FilePathLinkTarget,
    options: FilePathLinkOptions = {}
): boolean {
    const classified = classifyProtocolFilePath(target.path)
    if (!classified) {
        return false
    }

    return !classified.isAbsolute || isReadableAbsolutePath(target.path, options.workspacePath)
}

/**
 * Parses a Markdown href only when it unambiguously names a file in the
 * current project or a supported temporary directory. Relative paths are project-local; absolute
 * POSIX and Windows drive-root paths require the session workspace boundary
 * supplied by chat metadata. URL/query/fragment/custom-scheme targets remain
 * ordinary links.
 */
export function parseProjectFilePathHref(
    href: string,
    options: FilePathLinkOptions = {}
): FilePathLinkTarget | null {
    // An explicit link can identify an extensionless file inside the workspace.
    // Auto-detected paths use the more conservative checks below.
    const parsed = parseFilePathHref(href, true)
    if (!parsed) {
        return null
    }

    if (parsed.hasTraversal || (parsed.isAbsolute && !isReadableAbsolutePath(parsed.target.path, options.workspacePath))) {
        return null
    }

    return parsed.target
}

/**
 * Browsers serialize a Markdown href such as `/Users/me/project/App.tsx#L12`
 * as a full same-origin URL when it is copied. Recover that local file identity
 * only when the URL stays inside the current session workspace.
 */
export function parseSameOriginProjectFileUrl(
    href: string,
    options: SameOriginFileUrlOptions = {}
): FilePathLinkTarget | null {
    if (!options.origin) return null
    let url: URL
    try {
        url = new URL(href, options.origin)
    } catch {
        return null
    }
    if (
        url.origin !== options.origin
        || (url.protocol !== 'http:' && url.protocol !== 'https:')
        || url.username
        || url.password
        || url.search
    ) {
        return null
    }
    // Keep relative workspace paths on the normal project parser; interpreting
    // them here would prepend the Hub's web root.
    if (!hasUrlScheme(href.trim()) && !href.trim().startsWith('/')) return null
    return parseProjectFilePathHref(url.pathname + url.hash, options)
}

export type ClassifiedFileLink = {
    target: FilePathLinkTarget
    access: 'readable' | 'copy-only'
}

/** Keep file detection and the workspace access boundary in one place. */
export function classifyMarkdownFileLink(
    href: string,
    options: SameOriginFileUrlOptions & { documentPath?: string } = {}
): ClassifiedFileLink | null {
    const explicit = decodeFilePathLinkHref(href)
    if (explicit) {
        return {
            target: explicit,
            access: isProjectFilePathTarget(explicit, options) ? 'readable' : 'copy-only'
        }
    }

    const trimmedHref = href.trim()
    if (options.documentPath && !trimmedHref.startsWith('/') && !isWindowsDriveRootPath(trimmedHref) && !hasUrlScheme(trimmedHref)) {
        const parsed = parseFilePathHref(href, false, options.documentPath)
        if (parsed) {
            return {
                target: parsed.target,
                access: isProjectFilePathTarget(parsed.target, options) ? 'readable' : 'copy-only'
            }
        }
    }

    const readable = parseProjectFilePathHref(href, options) ?? parseSameOriginProjectFileUrl(href, options)
    if (readable) return { target: readable, access: 'readable' }

    const external = parseAbsoluteFilePathHref(href, options) ?? parseSameOriginAbsoluteFileUrl(href, options)
    return external ? { target: external, access: 'copy-only' } : null
}

function messageFileTarget(value: string, options: FilePathLinkOptions, inline: boolean): FilePathLinkTarget | null {
    if (value.length > 4096) return null
    if (!value.startsWith('/') && !isWindowsDriveRootPath(value)) {
        if (inline && /\s/.test(value)) return null
        const target = parseProjectFilePathHref(value, options)
        return !inline || target?.line ? target : null
    }

    // A code span must be just a path, not a shell command or a directory.
    if (/[|;&<>`*]|\s(?:[-/]|[a-z]:[\\/])/i.test(value)) return null
    const parsed = parseFilePathHref(value, true)
    if (!parsed?.isAbsolute || parsed.hasTraversal) return null
    const { path } = parsed.target
    if (/[\\/]$/.test(path) || path === options.workspacePath) return null
    const gitFile = /[\\/]\.git[\\/]/.test(path)
    const knownFile = hasKnownFileExtension(path) || gitFile || /[\\/](?:Makefile|Dockerfile|LICENSE|README|\.[\w-]+)$/.test(path)
    if (!knownFile && (!inline || /\s/.test(value))) return null
    // External files can only be copied. Never turn arbitrary routes in
    // prose into files just because they end with a familiar extension.
    if (isReadableAbsolutePath(path, options.workspacePath) || gitFile) return parsed.target
    if (!options.workspacePath) return null
    if (sharesFilesystemParent(path, options.workspacePath)) return parsed.target
    return inline && hasKnownFileExtension(path) && !/\s/.test(value) ? parsed.target : null
}

function linkTextNode(node: MarkdownNode, options: FilePathLinkOptions): MarkdownNode[] {
    const value = node.value ?? ''
    const parts: MarkdownNode[] = []
    let lastIndex = 0

    PATH_PATTERN.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = PATH_PATTERN.exec(value)) !== null) {
        const rawMatch = match[0]
        if (rawMatch.length > 4096) continue
        const previousChar = match.index > 0 ? value[match.index - 1] : ''
        if (previousChar === ':' || previousChar === '/' || previousChar === '\\' || previousChar === '.') {
            continue
        }
        const { path: displayPath, trailing } = splitTrailingPunctuation(rawMatch)
        const target = messageFileTarget(displayPath, options, false)
        if (!target) {
            continue
        }

        if (match.index > lastIndex) {
            parts.push({ type: 'text', value: value.slice(lastIndex, match.index) })
        }
        parts.push({
            type: 'link',
            url: createFileHref(target),
            title: null,
            children: [{ type: 'text', value: displayPath }]
        })
        if (trailing) {
            parts.push({ type: 'text', value: trailing })
        }
        lastIndex = match.index + rawMatch.length
    }

    if (parts.length === 0) return [node]
    if (lastIndex < value.length) {
        parts.push({ type: 'text', value: value.slice(lastIndex) })
    }
    return parts
}

function visit(node: MarkdownNode, options: FilePathLinkOptions, parentType: string | null = null): void {
    if (!node.children) return
    if (parentType === 'link' || parentType === 'linkReference') return

    const nextChildren: MarkdownNode[] = []
    for (const child of node.children) {
        if (child.type === 'link' || child.type === 'linkReference') {
            nextChildren.push(child)
            continue
        }
        if (child.type === 'inlineCode' && child.value) {
            const target = messageFileTarget(child.value, options, true)
            if (target) {
                // Give the normal file renderer a text label so it can shorten
                // the path while keeping the full target for preview or copy.
                nextChildren.push({ type: 'link', url: createFileHref(target), title: null, children: [{ type: 'text', value: child.value }] })
                continue
            }
        }
        if (child.type === 'text') {
            nextChildren.push(...linkTextNode(child, options))
            continue
        }
        visit(child, options, child.type ?? null)
        nextChildren.push(child)
    }
    node.children = nextChildren
}

export function remarkFilePathLinks(options: FilePathLinkOptions = {}) {
    return (tree: MarkdownNode) => visit(tree, options)
}
