import { DatabaseError } from './error'

// Return a single ordered metadata result, not one query per column/index.
// The caller binds the table and schema; no row values or DDL comments are read.
export function inspection(driver: 'mysql' | 'postgres', database: string, table: string, schema?: string) {
    if (driver === 'postgres') return {
        params: [schema ?? 'public', table],
        text: `WITH rel AS (
            SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p')
              AND pg_catalog.has_table_privilege(c.oid,'SELECT')
        )
        SELECT 'index' AS kind, i.relname AS name, 0 AS position, pg_catalog.pg_get_indexdef(i.oid) AS definition
        FROM rel JOIN pg_catalog.pg_index x ON x.indrelid=rel.oid JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid
        UNION ALL SELECT 'constraint', k.conname, 0, pg_catalog.pg_get_constraintdef(k.oid)
        FROM rel JOIN pg_catalog.pg_constraint k ON k.conrelid=rel.oid WHERE k.contype IN ('p','u','c','f')
        UNION ALL SELECT 'column', a.attname, a.attnum, pg_catalog.format_type(a.atttypid,a.atttypmod)
            || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
        FROM rel JOIN pg_catalog.pg_attribute a ON a.attrelid=rel.oid WHERE a.attnum>0 AND NOT a.attisdropped
        ORDER BY kind DESC, name, position LIMIT 101`
    }
    if (schema && schema !== database) throw new DatabaseError('db_readonly_only')
    return {
        params: [database, table, database, table, database, table, database, table],
        text: `SELECT CASE WHEN index_name='PRIMARY' THEN 'primary' WHEN non_unique=0 THEN 'unique' ELSE 'index' END AS kind,
            index_name AS name, seq_in_index AS ordinal, CONCAT(COALESCE(column_name,expression),IF(collation='D',' DESC','')) AS definition
            FROM information_schema.statistics WHERE table_schema=? AND table_name=?
        UNION ALL SELECT 'foreign', constraint_name, ordinal_position, CONCAT(column_name,' -> ',referenced_table_name,'.',referenced_column_name)
            FROM information_schema.key_column_usage WHERE table_schema=? AND table_name=? AND referenced_table_schema=table_schema
        UNION ALL SELECT 'check', tc.constraint_name, 0, cc.check_clause FROM information_schema.table_constraints tc
            JOIN information_schema.check_constraints cc ON cc.constraint_schema=tc.constraint_schema AND cc.constraint_name=tc.constraint_name
            WHERE tc.table_schema=? AND tc.table_name=? AND tc.constraint_type='CHECK'
        UNION ALL SELECT 'column', column_name, ordinal_position, CONCAT(column_type,IF(is_nullable='NO',' NOT NULL',''))
            FROM information_schema.columns WHERE table_schema=? AND table_name=?
        ORDER BY kind DESC, name, ordinal LIMIT 101`
    }
}
