import {
    PipelineCapabilityInputSchema,
    PipelineCapabilityOutputSchema,
    type PipelineCapabilityInput
} from '@hapi/protocol'
import {
    GitPushReceiptSchema,
    PipelineProviderSchema,
    type PipelineGitTarget,
    type PipelineReadResponse,
    type PipelineRun,
    type SessionPipelineQuery
} from '@hapi/protocol/schemas'
import { PipelineClient, PipelineProviderError } from '../pipelines/provider'
import type { PipelineStore } from '../store/pipelines'
import type { SyncEngine } from '../sync/syncEngine'

export type PipelineAdapterContext = {
    namespace: string
    machineId: string
    signal: AbortSignal
}

const failure = (error: string) => ({ ok: false as const, error })

function output(run: PipelineRun, project: string, branch: string, sha: string) {
    return PipelineCapabilityOutputSchema.parse({
        pluginId: 'pipeline', executed: true, provider: run.provider,
        project, branch, sha, runId: run.id, status: run.status
    })
}

function hasFullSha(value: string | undefined): value is string {
    return !!value && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)
}

function providerFailure(error: unknown) {
    if (error instanceof PipelineProviderError && error.kind === 'unauthorized') return failure('pipeline access denied')
    if (error instanceof PipelineProviderError && error.kind === 'not-found') return failure('pipeline not found')
    return failure('pipeline unavailable')
}

function targetFor(input: PipelineCapabilityInput, targets: PipelineGitTarget[], host: string): PipelineGitTarget | undefined {
    const project = input.trigger?.project ?? input.query?.project
    const candidates = targets.filter(target => target.host === host || input.provider === 'yunxiao')
    const matching = project ? candidates.filter(target => target.project === project) : candidates
    return matching.length === 1 ? matching[0] : undefined
}

export function createPipelineAdapter(
    store: PipelineStore,
    getEngine: () => SyncEngine | null,
    client = new PipelineClient(globalThis.fetch, async (namespace, runnerId, request): Promise<PipelineReadResponse> =>
        await getEngine()?.queryPipelineProvider(namespace, runnerId, request) ?? { status: 503 })
) {
    return {
        capabilityId: 'pipeline.run',
        async execute(raw: unknown, context: PipelineAdapterContext) {
            const parsed = PipelineCapabilityInputSchema.safeParse(raw)
            if (!parsed.success) return failure('invalid pipeline input')
            const input = parsed.data
            const provider = input.trigger?.provider ?? input.provider
            const providerCheck = PipelineProviderSchema.safeParse(provider)
            if (!providerCheck.success) return failure('unsupported pipeline provider')
            if (context.signal.aborted) return failure('pipeline cancelled')
            const connection = store.credentials(context.namespace, providerCheck.data, input.connectionSlot)
            if (!connection) return failure('pipeline not configured')
            if (connection.runnerId && connection.runnerId !== context.machineId) return failure('runner unavailable')
            const engine = getEngine()
            if (!engine) return failure('runner unavailable')
            const session = engine.getSessionByNamespace(input.sessionId, context.namespace)
            if (!session || !session.active || session.metadata?.machineId !== context.machineId || session.metadata.path !== input.directory) {
                return failure('session unavailable')
            }
            const host = connection.gitHost ?? new URL(connection.baseUrl).host
            const selection = input.query ?? input.trigger
            const explicitProject = selection?.project
            let probe: Awaited<ReturnType<SyncEngine['probePipelineGit']>> | undefined
            if (!explicitProject || providerCheck.data === 'yunxiao') {
                probe = await engine.probePipelineGit(context.namespace, context.machineId, {
                    cwd: input.directory,
                    ...(input.trigger?.branch ? { verifyBranch: input.trigger.branch } : {})
                }).catch(() => undefined)
                if (!probe) return failure('runner unavailable')
            }
            const target = targetFor(input, probe?.targets ?? [], host)
            const project = explicitProject ?? target?.project
            if (!project) return failure('repository not linked')

            if (input.query) {
                try {
                    if (providerCheck.data === 'gitlab') {
                        const runs = await client.queryGitlabCi(connection, { host, project }, input.query)
                        const run = runs[0]
                        if (!run || !hasFullSha(run.sha)) return failure('pipeline not found')
                        return PipelineCapabilityOutputSchema.parse({
                            pluginId: 'pipeline', executed: true, provider: 'gitlab', project,
                            branch: run.branch, sha: run.sha, runId: run.id, status: run.status
                        })
                    }
                    const branch = input.query.branch ?? target?.branch
                    const sha = hasFullSha(input.query.sha) ? input.query.sha : probe?.remoteSha
                    if (!branch || !sha) return failure('pipeline ref unavailable')
                    const git = GitPushReceiptSchema.parse({ host, project, branch, sha })
                    const definitions = await client.listFlowDefinitions(connection, git)
                    const recent = await client.listFlowRuns(connection, git, definitions.definitions, false)
                    const run = recent.runs[0]
                    const runSha = run?.sha ?? sha
                    if (!run || !hasFullSha(runSha)) return failure('pipeline not found')
                    return output(run, project, branch, runSha)
                } catch (error) {
                    return providerFailure(error)
                }
            }

            if (!input.trigger) return failure('query or trigger required')
            const branch = input.trigger.branch
            let sha: string | undefined = providerCheck.data === 'yunxiao' || !explicitProject
                ? probe?.remoteSha ?? undefined : undefined
            if (providerCheck.data === 'gitlab' && explicitProject) {
                sha = await client.gitlabBranchSha(connection, project, branch) ?? undefined
            }
            if (!hasFullSha(sha)) return failure('pipeline ref unavailable')
            const git = GitPushReceiptSchema.parse({ host, project, branch, sha })
            const definition = input.trigger.pipelineId
                ? (await client.flowDefinition(connection, git, input.trigger.pipelineId)) ?? undefined
                : undefined
            if (input.trigger.pipelineId && (!definition || !definition.canTrigger)) return failure('pipeline source mismatch')
            const token = store.triggerToken(connection)
            if (!token) return failure('pipeline trigger not authorized')
            if (context.signal.aborted) return failure('pipeline cancelled')
            try {
                const result = await client.triggerRun(connection, token, git, definition)
                if (context.signal.aborted) return failure('pipeline cancelled')
                store.recordTriggeredRun(context.namespace, input.sessionId, result.git, result.run)
                return output(result.run, project, branch, result.git.sha)
            } catch (error) {
                if (error instanceof PipelineProviderError && error.kind === 'unauthorized') return failure('pipeline access denied')
                if (error instanceof PipelineProviderError && error.kind === 'rejected') return failure('pipeline rejected')
                return failure('pipeline unavailable')
            }
        }
    }
}
