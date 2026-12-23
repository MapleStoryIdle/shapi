import { integrationActions, integrationSkill } from '@hapi/protocol'

// Only reviewed SHAPI bundles. Never promote a user/plugin skill just because its name matches.
const routes = new Map<string, { minimum: string; actions: string[] }>([
    ['public-share', { minimum: '1.1.0', actions: [
        '文件分享', '分享文件', '分享出去', '分享的文件', '分享链接', '公开链接', '限时链接', '外链', '收集反馈', '撤销分享'
    ] }],
    ['git-merge-current-to-target', { minimum: '1.0.2', actions: [
        '合并到', '合到', '合入', '合并当前分支', '当前分支合并', '推目标分支', '取消合并', '推送目标分支'
    ] }],
    ['agent-team', { minimum: '1.1.1', actions: [
        '多人协作', '团队协作', '分工', '任务复杂度', '开发风险', '子代理', '子智能体', '多代理', '并行开发', '独立审查'
    ] }],
    [integrationSkill, { minimum: '1.1.0', actions: integrationActions }]
])

export function managedActions(name: string): string[] {
    return routes.get(name)?.actions ?? []
}

export function managedMinimum(name: string): string | undefined {
    return routes.get(name)?.minimum
}

export function independentBundle(name: string, version: string | null): boolean {
    const floor = managedMinimum(name)
    if (!floor || !version || !/^\d+\.\d+\.\d+$/.test(version)) return false
    const actual = version.split('.').map(Number)
    for (const [i, min] of floor.split('.').map(Number).entries()) {
        if (actual[i] !== min) return actual[i] > min
    }
    return true
}
