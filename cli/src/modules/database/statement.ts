import type { DatabaseWebRequest } from '@hapi/protocol/schemas'
import { inspection } from './inspect'
import { ddlStatement } from './ddl'
import { DatabaseError } from './error'

type Target = { driver: 'mysql' | 'postgres'; database: string }
type Parameter = string | number | boolean | null
type Statement = { text: string; params: Parameter[] }

function reject(): never {
    throw new DatabaseError('db_readonly_only')
}

const disallowed = new Set((
    'INSERT UPDATE DELETE MERGE REPLACE CREATE ALTER DROP RENAME TRUNCATE GRANT REVOKE CALL DO EXECUTE ' +
    'COPY PREPARE SET RESET LOAD LOCK INTO OUTFILE DUMPFILE PROCEDURE ANALYZE EXPLAIN RECURSIVE FOR ' +
    'UNLOCK SHARE USE HANDLER IMPORT INSTALL EXPORT TABLE SQL_CALC_FOUND_ROWS'
).split(' '))

// Only familiar read functions and syntactic words that may precede parentheses.
// This is a conservative guardrail, not a substitute for a scoped, SELECT-only DB account.
const beforeParen = new Set((
    'SELECT DISTINCT AS IN EXISTS FROM JOIN ON AND OR NOT HAVING WHERE BY WHEN THEN ELSE OVER FILTER PARTITION ' +
    'UNION ALL INTERSECT EXCEPT USING CASE WITH BETWEEN ' +
    'COUNT SUM AVG MAX MIN ABS CEIL CEILING FLOOR ROUND TRUNC POWER SQRT SIGN MOD LOG EXP ' +
    'COALESCE NULLIF IF IFNULL GREATEST LEAST CAST DECIMAL NUMERIC VARCHAR CHAR ' +
    'LOWER UPPER LENGTH CHAR_LENGTH OCTET_LENGTH SUBSTR SUBSTRING CONCAT CONCAT_WS TRIM LTRIM RTRIM LEFT RIGHT ' +
    'POSITION LOCATE INSTR SPLIT_PART DATE DATE_FORMAT DATE_TRUNC DATE_PART DATE_ADD DATE_SUB ' +
    'TIMESTAMPDIFF TIMESTAMPADD DATEDIFF YEAR MONTH DAY HOUR MINUTE SECOND NOW CURRENT_TIMESTAMP CURDATE ' +
    'EXTRACT TO_CHAR TO_DATE TO_TIMESTAMP UNIX_TIMESTAMP FROM_UNIXTIME ' +
    'ROW_NUMBER RANK DENSE_RANK LAG LEAD FIRST_VALUE LAST_VALUE ' +
    'JSON_EXTRACT JSON_UNQUOTE JSON_LENGTH JSON_TYPE JSONB_TYPEOF'
).split(' '))

// No escaping ambiguities between NO_BACKSLASH_ESCAPES and PostgreSQL E-strings.
// Comments (including executable MySQL comments), dollar quotes, session variables,
// unknown punctuation, unterminated literals and additional statements fail closed.
export function readonlyStatement(input: string, driver: Target['driver']): string {
    const sql = input.trim().replace(/;$/, '').trimEnd()
    if (!/^(?:select|with)\b/i.test(sql) || /[\\\x00]/.test(sql)) reject()
    const lexer = /\s+|--|\/\*|[a-zA-Z_][a-zA-Z_0-9]*|[0-9]+(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?|'(?:[^']|'')*'|"(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|\$[1-9]\d*|::|[?,.()<>!=+*/%~-]/y
    let depth = 0
    let selected = false
    let previous = ''
    let prior = ''
    const from: boolean[] = []
    let tableExpected = false
    while (lexer.lastIndex < sql.length) {
        const match = lexer.exec(sql)
        if (!match) reject()
        const token = match[0].toUpperCase()
        if (!token.trim()) continue
        if (token === '--' || token === '/*' || disallowed.has(token)) reject()
        if (driver === 'mysql' ? token.startsWith('$') || token === '::' : token.startsWith('`') || token === '?') reject()
        // In MySQL a qualified table changes databases. Require unqualified
        // tables, allowing column qualifiers (a.id) in projections and joins.
        if (driver === 'mysql') {
            if (token === '(') {
                from[depth + 1] = tableExpected
            } else {
                if (tableExpected && (!/^[A-Z_`"]/.test(token) || /^\s*\./.test(sql.slice(lexer.lastIndex)))) reject()
                if (/^(SELECT|WHERE|GROUP|ORDER|LIMIT|HAVING|UNION|WINDOW)$/.test(token)) from[depth] = false
                if (/^(FROM|JOIN|STRAIGHT_JOIN)$/.test(token)) from[depth] = true
                tableExpected = from[depth] && /^(FROM|JOIN|STRAIGHT_JOIN|,)$/.test(token)
            }
        }
        if (token === '(') {
            if (++depth > 64 || prior === '.' || /^["'`]/.test(previous)) reject()
            if (/^[A-Z_]/.test(previous) && !beforeParen.has(previous)) reject()
        }
        if (token === ')' && --depth < 0) reject()
        if (!depth && token === 'SELECT') selected = true
        prior = previous
        previous = token
    }
    if (!selected || depth !== 0) reject()
    return sql
}

type MetadataRequest = Exclude<DatabaseWebRequest, { action: 'query' | 'explain' | 'ddl' }>

// Fixed templates, including the schema, table and LIKE search term as bound data.
function metadata(target: Target, request: MetadataRequest): Statement {
    const pg = target.driver === 'postgres'
    const fallback = pg ? 'public' : target.database
    if (request.action === 'browse') {
        const params = [fallback]
        function bind(value: string) {
            params.push(value)
            return pg ? '$' + params.length : '?'
        }
        // Order and seek with the same case-sensitive comparison, even on case-insensitive servers.
        const key = pg ? 't.table_name COLLATE "C"' : 'CAST(t.table_name AS BINARY)'
        const where = ['t.table_schema = ' + (pg ? '$1' : '?'), "t.table_type = 'BASE TABLE'"]
        if (request.after) where.push(key + ' > ' + bind(request.after))
        if (request.search) {
            const pattern = bind('%' + request.search.replace(/[!%_]/g, '!$&') + '%')
            const like = ` LIKE lower(${pattern}) ESCAPE '!'`
            where.push(request.by === 'column'
                ? `EXISTS (SELECT 1 FROM information_schema.columns c
                     WHERE c.table_schema = t.table_schema AND c.table_name = t.table_name
                       AND lower(c.column_name)${like})`
                : 'lower(t.table_name)' + like)
        }
        return {
            text: `SELECT t.table_name AS table_name
                   FROM information_schema.tables t WHERE ${where.join(' AND ')} ORDER BY ${key}`,
            params
        }
    }
    const schema = request.schema ?? fallback
    if (!pg && schema !== target.database) reject()
    const first = pg ? '$1' : '?'
    const second = pg ? '$2' : '?'
    if (request.action === 'tables') return {
        text: `SELECT table_schema AS table_schema, table_name AS table_name, table_type AS table_type
               FROM information_schema.tables WHERE table_schema = ${first} ORDER BY table_name`,
        params: [schema]
    }
    if (request.action === 'search') return {
        text: `SELECT object_type, object_schema, object_name, parent_name FROM (
                 SELECT lower(table_type) AS object_type, table_schema AS object_schema,
                        table_name AS object_name, NULL AS parent_name FROM information_schema.tables
                 UNION ALL
                 SELECT 'column', table_schema, column_name, table_name FROM information_schema.columns
               ) objects WHERE object_schema = ${first} AND lower(object_name) LIKE lower(${second}) ESCAPE '!'
               ORDER BY object_type, object_name, parent_name`,
        params: [schema, '%' + request.search.replace(/[!%_]/g, '!$&') + '%']
    }
    // Avoid exposing column defaults (which can contain credentials).
    const keys = pg ? `
        (SELECT string_agg(DISTINCT CASE k.contype WHEN 'p' THEN 'PRIMARY KEY'
             WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY' END, ', ')
         FROM pg_catalog.pg_constraint k
         WHERE k.conrelid = to_regclass(format('%I.%I', c.table_schema, c.table_name))
           AND c.ordinal_position = ANY(k.conkey))
        AS column_key,
        (SELECT string_agg(DISTINCT ix.relname, ', ') FROM pg_catalog.pg_class tbl
         JOIN pg_catalog.pg_namespace n ON n.oid = tbl.relnamespace
         JOIN pg_catalog.pg_index i ON i.indrelid = tbl.oid
         JOIN pg_catalog.pg_class ix ON ix.oid = i.indexrelid
         JOIN pg_catalog.pg_attribute a ON a.attrelid = tbl.oid AND a.attnum = ANY(i.indkey)
         WHERE n.nspname = c.table_schema AND tbl.relname = c.table_name AND a.attname = c.column_name)
        AS index_names,
        (SELECT string_agg(pg_get_constraintdef(k.oid), ', ')
         FROM pg_catalog.pg_constraint k
         WHERE k.conrelid = to_regclass(format('%I.%I', c.table_schema, c.table_name))
           AND k.contype = 'f' AND c.ordinal_position = ANY(k.conkey)) AS foreign_keys` : `
        c.column_key AS column_key,
        (SELECT group_concat(DISTINCT index_name ORDER BY index_name)
         FROM information_schema.statistics s
         WHERE s.table_schema = c.table_schema AND s.table_name = c.table_name AND s.column_name = c.column_name)
        AS index_names,
        (SELECT group_concat(concat(referenced_table_name, '.', referenced_column_name))
         FROM information_schema.key_column_usage k
         WHERE k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name
           AND k.referenced_table_schema = c.table_schema) AS foreign_keys`
    const type = pg ? `CASE
        WHEN c.data_type IN ('character', 'character varying') AND c.character_maximum_length IS NOT NULL
            THEN concat(c.data_type, '(', c.character_maximum_length, ')')
        WHEN c.data_type = 'numeric' AND c.numeric_precision IS NOT NULL
            THEN concat(c.data_type, '(', c.numeric_precision, ',', c.numeric_scale, ')')
        ELSE c.data_type END`
        : "CASE WHEN c.data_type IN ('enum', 'set') THEN c.data_type ELSE c.column_type END"
    return {
        text: `SELECT c.column_name AS column_name, ${type} AS data_type, c.is_nullable AS is_nullable,
                      c.ordinal_position AS ordinal_position, ${keys}
               FROM information_schema.columns c WHERE c.table_schema = ${first} AND c.table_name = ${second}
               ORDER BY c.ordinal_position`,
        params: [schema, request.table]
    }
}

export function buildStatement(target: Target, request: DatabaseWebRequest): Statement {
    if (request.action === 'schema' && request.detail === 'indexes') {
        return inspection(target.driver, target.database, request.table, request.schema)
    }
    if (request.action === 'ddl' || request.action === 'schema' && request.detail === 'ddl') {
        const schema = request.action === 'schema' ? request.schema : undefined
        if (target.driver === 'mysql' && schema !== undefined && schema !== target.database) reject()
        return ddlStatement(target.driver, request.table, schema)
    }
    const limit = (request.maxRows ?? 100) + 1
    if (request.action === 'query' || request.action === 'explain') {
        const sql = readonlyStatement(request.sql, target.driver)
        return {
            text: request.action === 'explain'
                ? 'EXPLAIN ' + sql
                : `SELECT * FROM (\n${sql}\n) AS shapi_read LIMIT ${limit}`,
            params: request.params ?? []
        }
    }
    const statement = metadata(target, request)
    return { text: statement.text + ' LIMIT ' + limit, params: statement.params }
}
