import { DatabaseError } from './error'

// A deliberately small grammar, not a blacklist. No qualified names, expressions,
// subqueries, executable comments, session directives or extra statements.
export function checkedWrite(input: string): string {
    function deny(): never { throw new DatabaseError('db_invalid_request') }
    if (input.length > 8192 || /[\\\p{Cf}\p{Zl}\p{Zp}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(input)) deny()
    const sql = input.trim().replace(/;$/, '').trimEnd()
    const tokens: string[] = []
    const lexer = /[ \r\n\t]+|'(?:[^']|'')*'|[a-zA-Z_][a-zA-Z0-9_]*|-?\d+(?:\.\d+)?|<>|!=|<=|>=|[(),=<>]/y
    while (lexer.lastIndex < sql.length) {
        const m = lexer.exec(sql)
        if (!m || tokens.length > 1024) deny()
        if (m[0].trim()) tokens.push(m[0].startsWith("'") ? "'" : m[0].toUpperCase())
    }
    let pos = 0
    function take(...words: string[]) {
        if (!words.includes(tokens[pos])) return false
        pos++
        return true
    }
    function need(...words: string[]) { if (!take(...words)) deny() }
    function name() {
        if (!/^[A-Z_][A-Z_0-9]{0,62}$/.test(tokens[pos++] ?? '')) deny()
    }
    function literal() {
        if (!take("'", 'TRUE', 'FALSE', 'NULL') && !/^-?[0-9]+(?:\.[0-9]+)?$/.test(tokens[pos++] ?? '')) deny()
    }
    function number() { if (!/^\d{1,5}$/.test(tokens[pos++] ?? '')) deny() }
    function list(item: () => void) {
        need('(')
        do { item() } while (take(','))
        need(')')
    }
    function where() {
        need('WHERE')
        do {
            if (/^(TRUE|FALSE|NULL|CURRENT_|USER$|LOCALTIME|SESSION_USER|SYSTEM_USER)/.test(tokens[pos] ?? '')) deny()
            name()
            if (take('IS')) { take('NOT'); need('NULL') }
            else if (take('IN')) list(literal)
            else { need('=', '!=', '<>', '>', '>=', '<', '<='); literal() }
        } while (take('AND'))
    }
    if (take('INSERT')) {
        need('INTO'); name()
        if (tokens[pos] === '(') list(name)
        need('VALUES')
        do { list(literal) } while (take(','))
    } else if (take('UPDATE')) {
        name(); need('SET')
        do { name(); need('='); literal() } while (take(','))
        where()
    } else if (take('DELETE')) {
        need('FROM'); name(); where()
    } else if (take('CREATE')) {
        need('TABLE')
        if (take('IF')) { need('NOT'); need('EXISTS') }
        name()
        list(() => {
            if (take('PRIMARY')) { need('KEY'); list(name); return }
            if (take('UNIQUE')) { list(name); return }
            name()
            need('INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'VARCHAR', 'CHAR', 'TEXT', 'DATE', 'DATETIME',
                'TIMESTAMP', 'BOOLEAN', 'BOOL', 'DECIMAL', 'NUMERIC', 'REAL', 'FLOAT', 'SERIAL', 'BIGSERIAL', 'UUID', 'JSON', 'JSONB')
            if (take('(')) { number(); if (take(',')) number(); need(')') }
            while (pos < tokens.length) {
                if (take('PRIMARY')) need('KEY')
                else if (take('NOT')) need('NULL')
                else if (take('DEFAULT')) literal()
                else if (!take('NULL', 'UNIQUE', 'AUTO_INCREMENT', 'UNSIGNED')) break
            }
        })
    } else if (take('DROP')) {
        need('TABLE')
        if (take('IF')) need('EXISTS')
        name()
    } else deny()
    if (pos !== tokens.length) deny()
    return sql
}
