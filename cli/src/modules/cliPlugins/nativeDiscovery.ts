import { createHash } from 'node:crypto'
import { basename, dirname } from 'node:path'
import type { CliPluginSummary } from '@hapi/protocol/schemas'
import type { Action, Manifest } from './adapters'
import { legacyLogAdapter } from './profiles'

type Access = NonNullable<CliPluginSummary['commandAccess']>
type Source = {
    manifest: Manifest; sha256?: string; version: string; path?: string; contract: string
    commandGrant?: Pick<Access, 'catalog' | 'useLocalLogin' | 'nativeSource' | 'nativeDiscovery'>
}
type Catalog = { access: Access; actions: Action[]; nativeId?: string }
const cache = new WeakMap<Source, Catalog>()

// Existing authorizations remain unchanged until an owner explicitly switches.
// Once approved there is one root argv action, not a second list of wrapper
// commands alongside it. Never interpret a legacy group grant as native.
export function commandCatalog(row: Source): Catalog | null {
    const { manifest, path, sha256, commandGrant } = row
    if (!path || !sha256 || manifest.adapter !== 'typed-flags-v1' || legacyLogAdapter(manifest.pluginId)) return null
    const known = cache.get(row)
    if (known) return known
    const catalog = createHash('sha256').update(JSON.stringify(['native-only-v1', row.contract, path, row.version, sha256])).digest('hex')
    const requiresOriginal = basename(dirname(path)) === 'adapters'
    const needsReview = !!commandGrant && (!commandGrant.nativeDiscovery || commandGrant.catalog !== catalog
        || requiresOriginal && !commandGrant.nativeSource)
    const grant = needsReview ? undefined : commandGrant
    const access: Access = { catalog, needsReview, requiresOriginal,
        canUseLocalLogin: !manifest.configDirectory && !manifest.credentialKind,
        nativeSource: grant?.nativeSource, nativeDiscovery: grant?.nativeDiscovery, useLocalLogin: grant?.useLocalLogin ?? false }
    const result: Catalog = { access, actions: needsReview ? [] : manifest.actions }
    if (grant?.nativeDiscovery) {
        let id = 'native'
        for (let i = 1; manifest.actions.some(a => a.id === id); i++) id = 'native.' + i
        result.nativeId = id
        result.actions = [{ id, title: '原生帮助与命令', intents: [manifest.pluginId], argvPrefix: [],
            helpArgv: [], inputs: [], risk: 'native', result: { format: 'auto' } }]
    }
    cache.set(row, result)
    return result
}

export function grantedCommands(row: Source) {
    return commandCatalog(row)?.actions ?? row.manifest.actions
}
