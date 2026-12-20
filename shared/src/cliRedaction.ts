const mask = '[redacted]'
const sensitive = /^(?:password|passwd|pwd|secret|secretkey|awssecretaccesskey|awsaccesskeyid|awssecuritytoken|awssessiontoken|token|authorization|proxyauthorization|cookie|setcookie|apikey|accesskey|accesskeyid|accesskeysecret|privatekey|clientsecret|signature|credential|credentials|sessionid|sessionkey|securitytoken|accesstoken|refreshtoken|idtoken|authtoken|bearertoken|sessiontoken|xapikey)$/i
const assignment = /(\b(?:password|passwd|pwd|secret(?:[-_]?key)?|aws[-_]?(?:secret[-_]?access[-_]?key|access[-_]?key[-_]?id|session[-_]?token)|(?:access|refresh|auth|security|session|id|bearer)[_-]?token|token|(?:x[-_])?api[-_]?key|access[-_]?key(?:[-_]?(?:secret|id))?|private[-_]?key|client[-_]?secret|signature|session[-_]?(?:id|key)|authorization|cookie|set-cookie)\b["']?[ \t]*[:=][ \t]*)(?:\[redacted\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s,;&}\]]+)/gi
const privateKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g
const bearer = /\b(?:bearer|basic)[ \t]+[^\s,;'"<>]+/gi
const credential = /\b(?:LTAI[A-Za-z0-9]{12,}|AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|glpat-[\w-]{12,}|gh[pousr]_[\w-]{16,}|github_pat_[\w-]{16,}|sk-[\w-]{16,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|sp[wr][\w-]{43})(?![\w-])/g

// Don't round long business IDs when forwarding JSON through the Runner's JSON transport.
export function parseCliJson(source: string): unknown {
    return JSON.parse(source, (_key: string, value: unknown, ctx?: { source?: string }) =>
        typeof value === 'number' && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value))
            ? ctx?.source ?? String(value) : value)
}

export function redactCliData(input: unknown, secrets: string[] = []) {
    let replacements = 0
    function cleanText(value: string) {
        let text = value
        for (const secret of secrets) if (secret) text = text.replaceAll(secret, mask)
        text = text.replace(privateKey, mask)
            .replace(/(:\/\/)[^/\s@]+@/g, '$1' + mask + '@')
            .replace(/(\b(?:set-cookie|cookie|authorization|proxy-authorization):)[^\r\n]*/gi, '$1 ' + mask)
            .replace(bearer, mask)
            .replace(assignment, '$1' + mask)
            .replace(/(--(?:password|passwd|secret|(?:access-)?token|api-key|client-secret)[ \t]+)(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1' + mask)
            .replace(credential, mask)
        if (text !== value) replacements++
        return text
    }
    function clean(value: unknown, depth: number): unknown {
        if (depth > 128) throw new RangeError('RESULT_TOO_LARGE')
        if (typeof value === 'string') {
            // Nested JSON is common in log message fields. Preserve the original spelling if unchanged.
            const trimmed = value.trim()
            if (depth && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
                let parsed: unknown
                try { parsed = parseCliJson(trimmed) } catch { return cleanText(value) }
                const prior = replacements
                const nested = clean(parsed, depth + 1)
                return replacements !== prior ? JSON.stringify(nested) : value
            }
            return cleanText(value)
        }
        if (Array.isArray(value)) return value.map(item => clean(item, depth + 1))
        if (!value || typeof value !== 'object') return value
        const object: Record<string, unknown> = Object.create(null)
        for (const [key, item] of Object.entries(value)) {
            const name = cleanText(key)
            if (sensitive.test(key.replace(/[-._\s]/g, ''))) {
                object[name] = mask
                replacements++
            } else object[name] = clean(item, depth + 1)
        }
        return object
    }
    const data = clean(input, 0)
    return { data, redacted: replacements > 0 }
}
