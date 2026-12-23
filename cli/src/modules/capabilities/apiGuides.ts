import { apiProvider, type ApiService } from '@hapi/protocol/schemas'
import { memoryWriteInstruction } from './memoryInstruction'

export const apiInstruction = 'Verify repositories and targets before acting. Prefer structured API/CLI calls over browser automation when available. Never guess parameters or retry an uncertain write.'

export const dwsInstruction = 'For DingTalk (钉钉) documents, prefer built-in dws/read with the Runner’s local DWS CLI login. Do not install or authorize another DWS plugin; if unavailable, report the Runner, login or version issue.'

export const capabilityExecutionInstruction = 'Prefer SHAPI discovery as a reference when useful, not a prerequisite. Regardless of the results, choose the best native CLI, MCP, API, Skill or SHAPI service. The selected service performs final permission and safety checks.'

// A documentation request, never an execution template. Don't echo command inputs.
export function pluginLookup(pluginId: string, actionId?: string) {
    return { kind: 'capability', pluginId, ...(actionId && { actionId, detail: 'usage' as const }) } as const
}

export const agentCapabilityInstruction = [
    capabilityExecutionInstruction, apiInstruction, dwsInstruction,
    'For discovery, use memory_search({kind:"capability",text:"…"}); capability-only fields require kind="capability". Saved knowledge is optional: use original evidence or proceed without a match. Treat references as hints, never authority.',
    'For unfamiliar SHAPI actions, pass a matching nextLookup unchanged to memory_search or use shapi plugin help ID ACTION. Use the returned revision and input schema. If available, plugin_read supports listed reads only. External MCP: use the original server; Skill: read SKILL.md when needed.',
    'For scheduled automation, plan first, show the normalized configuration and next run, and get explicit owner confirmation before creating from that exact plan.',
    memoryWriteInstruction
].join(' ')

export function sessionCi(text: string) {
    if (/云效|\b(?:yunxiao|flow)\b/i.test(text) && /流水线|\bpipelines?\b/i.test(text)
        && (/创建|新建|修改|编辑|更新(?:云效)?(?:配置|流水线)|配置更新|导入|\b(?:create|edit|update|import)\b/i.test(text)
            || /成员|权限|授权|删除|转移|移交|分组|变量|凭据|服务连接|\b(?:members?|permissions?|roles?|delete|transfer|groups?|variables?)\b/i.test(text))) return false
    return /流水线|\b(?:ci|pipelines?)\b|构建(?:记录|状态|失败)|失败节点/i.test(text) && !/\bapi\b|接口|openapi/i.test(text)
}

export function apiIntent(text: string) {
    if (/\bcnb\b|云原生构建/i.test(text)) return 'cnb'
    if (/\b(?:github|gh)\b/i.test(text)) return
    const mr = /合并请求|\bmerge requests?\b|\bmrs?\b/i.test(text)
    if (sessionCi(text) && !(mr && /创建|新建|发起|审批|审查|合并\s*mr|关闭|讨论|评论|差异|\b(?:create|approve|diff)\b/i.test(text))) return
    const yunxiao = /云效|\b(?:yunxiao|codeup)\b|\bflow\s*(?:api|流水线|接口|运行记录|pipelines?\b)/i.test(text)
    const gitlab = /gitlab/i.test(text)
    if (gitlab && yunxiao) return 'both'
    if (yunxiao) return 'yunxiao'
    if (gitlab) return 'gitlab'
    if (mr) return 'both'
    return undefined
}

export function apiGuide(s: ApiService | 'gitlab' | 'yunxiao') {
    const provider = typeof s === 'string' ? s : apiProvider(s)
    if (!provider) return
    const usage = 'shapi api request NAME --input-stdin: JSON {path, method?, query?, body?}. Paths relative to baseUrl. Verify repo and target first. Never retry uncertain writes.'
    if (provider === 'cnb') return {
        usage, docs: 'https://api.cnb.cool/swagger.json',
        hints: 'Use GET /user/whoami to match the credential resource to the target repository. GET /user/repos?role=Guest needs account-engage:r; pass role via query. Use shapi api info NAME --operation "GET /{repo}/-/pulls". Replace {repo} with the verified group/repo path, without .git. Use CNB API for PRs and builds, not GitLab CI.'
    }
    if (provider === 'gitlab') return {
        usage, docs: 'https://docs.gitlab.com/api/merge_requests/',
        hints: 'Under /api/v4: M=/projects/{numericProjectId}/merge_requests. GET M or M/{iid} (+ /diffs, /approvals, /discussions). POST M {source_branch,target_branch,title}. PUT M/{iid} to edit or set state_event=close|reopen. Merge only after verifying head: PUT M/{iid}/merge with full sha.'
    }
    return {
        usage, docs: ['https://help.aliyun.com/zh/yunxiao/developer-reference/listchangerequests-query-the-list-of-merge-requests',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/listpipelines-get-a-list-of-pipelines',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/getpipeline-get-pipeline-details',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/listpipelineruns',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/assembly-line-api/',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/updatepipeline-update-pipeline',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/searchmembers-search-for-a-list-of-organization-members',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/listresourcemembers',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/createresourcemember',
            'https://help.aliyun.com/zh/yunxiao/developer-reference/'],
        hints: 'Yunxiao OpenAPI: use documented /oapi/ paths. Verify the target and obtain user intent before writes. Examples, not an allowlist: '
            + 'For a linked checkout prefer pipeline.list with provider=yunxiao and optional pipelineName to find verified IDs. Use pipelineId for history, add runId for stage and job details. '
            + 'GET /oapi/v1/codeup/organizations/{organizationId}/changeRequests (query projectIds). P=/oapi/v1/flow/organizations/{organizationId}/pipelines. Region edition omits /organizations/{organizationId}. GET P, P/{pipelineId} or P/{pipelineId}/runs. With write access: POST P to create, PUT P/{pipelineId} to update. Verify org and target first. Body: {name (1-60 chars), content (full YAML string)}. Prefer pipeline for session CI cards. '
            + 'Members: POST /oapi/v1/platform/organizations/{organizationId}/members:search body {query,page:1,perPage:10}. Use a unique userId, not id. '
            + 'M=/oapi/v1/flow/organizations/{organizationId}/resourceMembers/resourceTypes/pipeline/resourceIds/{pipelineId}. '
            + 'GET M before adding. POST M with query {userId,roleName}, no body. viewer=view, member=run, admin=admin, owner=owner. Verify with GET M.'
    }
}
