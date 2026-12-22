import { isMemoryAcknowledgement, needsLiveData } from '@hapi/protocol/memoryRank'
import { MemoryOperationSchema, type GrowthProject } from '@hapi/protocol/schemas'
import type { GrowthStore, InjectionPlan } from '../../store/growth'
import { keyOf, type ScopedViewer } from '../../store/viewerKey'
import type { SyncEngine } from '../../sync/syncEngine'

// Prepare only. Budget and permissions are checked at the synchronous insert,
// after wake/adoption. Even a miss advances the window once actually consumed.
export async function autoRecall(growth: GrowthStore, engine: Pick<SyncEngine, 'projectMemoryContext' | 'memoryEmbed'>,
    owner: ScopedViewer, project: GrowthProject, text: string, sessionId: string, localId?: string): Promise<InjectionPlan | undefined> {
    try {
        if (text.trimStart().startsWith('/')) return
        const autoGeneration = growth.autoGeneration(owner, true)
        if (!autoGeneration || (localId && growth.hasMessage(sessionId, localId))) return
        const plan: InjectionPlan = { owner, sessionId, ...project }
        if (text.includes('〔SHAPI') || !MemoryOperationSchema.safeParse({ action: 'search', text }).success ||
            needsLiveData(text) || isMemoryAcknowledgement(text)) return plan
        const signal = AbortSignal.timeout(450)
        const { namespace } = owner
        const { machineId, path } = project
        const context = await Promise.race([
            engine.projectMemoryContext(namespace, machineId, path),
            new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }))
        ])
        if (!context || signal.aborted || context.uncertain) {
            if (growth.autoGeneration(owner) === autoGeneration) growth.quality.count(keyOf(owner), 'auto', signal.aborted ? 'timeout' : 'context')
            return plan
        }
        await growth.recall(owner, project, context, text, 'auto',
            input => engine.memoryEmbed(namespace, machineId, input), signal, (candidates, generation) => {
                if (candidates.length && !signal.aborted) Object.assign(plan, { candidates, generation, context })
            }, { sessionId, autoGeneration })
        return plan
    } catch {
        if (growth.autoGeneration(owner)) growth.quality.count(keyOf(owner), 'auto', 'failure')
        return undefined
    }
}
