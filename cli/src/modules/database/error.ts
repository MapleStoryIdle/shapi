// Closed error vocabulary only. Driver errors can contain SQL, hostnames, usernames or data.
type DatabaseCode =
    | 'db_invalid_request' | 'db_readonly_only' | 'db_busy' | 'db_timeout'
    | 'db_unavailable' | 'db_query_failed' | 'db_result_too_large'

export class DatabaseError extends Error {
    constructor(readonly code: DatabaseCode) {
        super(code)
        this.name = 'DatabaseError'
    }
}
