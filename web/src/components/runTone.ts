import type { AutomationRun, RuleRun } from '@hapi/protocol/schemas'

// A completed run is ordinary text. Reserve emphasis for work in progress or problems.
export function runTone(status: AutomationRun['status'] | RuleRun['status']) {
    switch (status) {
        case 'failed':
            return 'error'
        case 'approval':
        case 'retry':
        case 'unconfigured':
        case 'uncertain':
            return 'warning'
        case 'running':
        case 'waiting':
        case 'queued':
        case 'sending':
            return 'active'
        case 'cancelled':
        case 'empty':
        case 'skipped':
            return 'muted'
        default:
            return 'default'
    }
}
