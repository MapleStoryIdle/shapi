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

// Interactive tool results aren't audit/approval previews. The service owns
// its result filtering; don't infer secrets from business keys or prose.
const shapiCredential = /\bsp[wr][\w-]{43}(?![\w-])/g
export function cliResultTextGuard(secrets: readonly string[] = []) {
    const forms = [...new Set(secrets.filter(Boolean).flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)]))]
        .sort((a, b) => b.length - a.length)
        // Unsafe JSON integers are transported as strings. A numeric secret
        // isn't an exact echo when it is just a substring of a larger ID.
        .map(secret => /^\d+$/.test(secret) ? new RegExp('(?<!\\d)' + secret + '(?!\\d)', 'g') : secret)
    return (value: string) => {
        let result = value
        for (const secret of forms) result = result.replaceAll(secret, mask)
        return result.replace(shapiCredential, mask).replace(privateKey, mask)
    }
}

export function protectCliResult(input: unknown, secrets: readonly string[] = []) {
    const guard = cliResultTextGuard(secrets)
    const exact = new Set(secrets.filter(Boolean))
    let redacted = false
    function text(value: string) {
        const result = guard(value)
        redacted ||= result !== value
        return result
    }
    function clean(value: unknown, depth: number): unknown {
        if (depth > 128) throw new RangeError('RESULT_TOO_LARGE')
        if (typeof value === 'string') return text(value)
        if ((value === null || typeof value === 'number' || typeof value === 'boolean')
            && (exact.has(String(value)) || Object.is(value, -0) && exact.has('-0'))) {
            redacted = true
            return mask
        }
        if (Array.isArray(value)) return value.map(item => clean(item, depth + 1))
        if (!value || typeof value !== 'object') return value
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), clean(item, depth + 1)]))
    }
    const data = clean(input, 0)
    return { data, redacted }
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
