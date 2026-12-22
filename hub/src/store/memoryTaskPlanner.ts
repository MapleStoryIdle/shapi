import type { GrowthProject, MemoryContext, MemoryTaskContext, MemoryTaskType } from '@hapi/protocol/schemas'

export type MemoryTaskPlan = MemoryTaskContext & {
    identifiers: string[]
    ftsTerms: string[]
    queryVariants: string[]
    semanticQuery: string
    temporalMarker?: string
}

const filePattern = /(?:^|[\s'"`(])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|sql|md|json|yaml|yml|toml|sh))(?![A-Za-z0-9_])/gi
const identifierPattern = /(?<![A-Za-z0-9_])(?:[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*|[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*)(?![A-Za-z0-9_])/g
const branchPattern = /(?:分支|branch)\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9._/-]+)/i
const languagePatterns: [RegExp, string][] = [
    [/\b(?:typescript|ts|tsx)\b|\.tsx?\b/i, 'typescript'],
    [/\b(?:javascript|js|jsx)\b|\.jsx?\b/i, 'javascript'],
    [/\bpython\b|\.py\b/i, 'python'],
    [/\bgolang\b|\bgo\b|\.go\b/i, 'go'],
    [/\brust\b|\.rs\b/i, 'rust'],
    [/\bjava\b|\.java\b/i, 'java']
]
const taskPatterns: [RegExp, MemoryTaskType][] = [
    [/修复|缺陷|bugfix|bug|报错|故障/i, 'bugfix'],
    [/测试|单测|test|spec/i, 'test'],
    [/构建|打包|build|compile/i, 'build'],
    [/部署|上线|发布|deploy|release/i, 'deploy'],
    [/排查|调试|debug|定位|诊断/i, 'debug'],
    [/架构|设计|方案|architecture|设计决策/i, 'architecture'],
    [/重构|refactor|迁移|改造/i, 'refactor']
]
const temporalPattern = /(?:当前|现在|目前|以前|之前|历史|旧版|新版|迁移后|升级后|上次|最近|截至[^，。！？?]*)/
const genericIdentifiers = new Set(['bug', 'api', 'ci', 'cd', 'git', 'sql', 'ui', 'ux', 'repo', 'test'])

function unique(values: string[]) {
    return [...new Set(values.map(value => value.trim()).filter(value => value.length >= 2))]
}

export function planMemoryTask(text: string, project: GrowthProject, context: MemoryContext): MemoryTaskPlan {
    const files = unique([...text.matchAll(filePattern)].map(match => match[1]).filter((value): value is string => !!value))
    const branch = text.match(branchPattern)?.[1]
    const symbols = unique([...text.matchAll(identifierPattern)]
        .map(match => match[0])
        .filter(value => !genericIdentifiers.has(value.toLowerCase()))
        .filter(value => /[A-Z_$]/.test(value[0] ?? '') || value.includes('.') || /\d/.test(value)))
        .filter(value => !files.includes(value))
        .slice(0, 16)
    const taskType = taskPatterns.find(([pattern]) => pattern.test(text))?.[1] ?? 'other'
    const language = languagePatterns.find(([pattern]) => pattern.test(text))?.[1]
    const identifiers = unique([
        ...files,
        ...symbols,
        ...(branch ? [branch] : [])
    ]).slice(0, 16)
    const inherited: MemoryTaskContext = {
        repository: context.repository,
        directory: context.path,
        files: files.length ? files : undefined,
        symbols: symbols.length ? symbols : undefined,
        branch,
        language,
        taskType
    }
    const temporalMarker = text.match(temporalPattern)?.[0]
    // Task labels are ranking metadata, not lexical evidence. Adding "deploy"
    // to a Chinese query would dilute the existing FTS coverage, so only
    // concrete identifiers enter the lexical candidate pool.
    const ftsTerms = identifiers.slice(0, 24)
    const queryVariants = unique([
        text,
        identifiers.join(' '),
        [taskType === 'other' ? '' : taskType, language, ...files, ...symbols].filter(Boolean).join(' ')
    ]).slice(0, 3)
    return {
        ...inherited,
        identifiers,
        ftsTerms,
        queryVariants,
        semanticQuery: queryVariants.join(' ').slice(0, 800),
        ...(temporalMarker ? { temporalMarker } : {})
    }
}
