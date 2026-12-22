/** Explicit POSIX temporary file paths; filesystem containment is checked by the Runner. */
export function isTemporaryFilePath(path: string): boolean {
    return (path.startsWith('/tmp/') || path.startsWith('/private/tmp/'))
        && !/[\0\\]/.test(path)
        && !path.split('/').some((part) => part === '.' || part === '..')
        && !path.endsWith('/')
}
