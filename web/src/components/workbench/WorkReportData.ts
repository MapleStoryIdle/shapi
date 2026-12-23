import type { WorkDay, WorkSchedule } from '@hapi/protocol/schemas'
import type { I18nContextValue } from '@/lib/use-translation'
import type { WorkSession } from './WorkbenchUI'

export type Audience = WorkSchedule['audience']
type DaySession = WorkDay['sessions'][number]
type Project = { key: string; name: string; path: string; machine: string | null; files: string[]; sessions: DaySession[] }

function withinPath(file: string, cwd: string): string {
    const root = cwd.replace(/[\\/]+$/, '')
    return root && (file.startsWith(`${root}/`) || file.startsWith(`${root}\\`)) ? file.slice(root.length + 1) : file
}

export function groupWorkReport(sessions: DaySession[], options: WorkSession[]): Project[] {
    const projects = new Map<string, Project>()
    const machines = new Map(options.flatMap((option) => option.metadata?.machineId
        ? [[option.metadata.machineId, option.machineLabel] as const] : []))
    const sessionMachines = new Map(options.map((option) => [option.id, option.metadata?.machineId]))
    for (const session of sessions) {
        const machineId = session.machineId ?? sessionMachines.get(session.sessionId)
        const key = JSON.stringify([machineId ?? session.sessionId, session.path])
        const project = projects.get(key) ?? {
            key, path: session.path, name: session.path.split(/[\\/]+/).filter(Boolean).at(-1) || session.title || session.sessionId,
            machine: machineId ? machines.get(machineId) || machineId.slice(0, 8) : null,
            files: [], sessions: []
        }
        project.sessions.push(session)
        project.files = [...new Set([...project.files, ...session.files.map((file) => withinPath(file, session.path))])].sort()
        projects.set(key, project)
    }
    return [...projects.values()]
}

export function preferredReportSession(options: WorkSession[], sessions: DaySession[]): string {
    return options.find((option) => option.active && sessions.some((session) => session.sessionId === option.id))?.id
        ?? options.find((option) => option.active && sessions.some((session) => session.machineId === option.metadata?.machineId
            && session.path === option.metadata?.path))?.id
        ?? options.find((option) => option.active)?.id
        ?? options[0]?.id ?? ''
}

export function recordedReportText(day: string, projects: Project[], audience: Audience, truncated: boolean, t: I18nContextValue['t']): string {
    return [
        `# ${t('workbench.report.title')} · ${day}`,
        ...projects.map((project) => [
            `## ${project.name}${audience === 'personal' && project.machine ? ` · ${project.machine}` : ''}`,
            audience === 'personal' ? project.path : '',
            project.files.length ? `${t('workbench.report.development')}: ${project.files.join(', ')}` : '',
            ...project.sessions.map((session) => [
                `- ${session.title || session.sessionId.slice(0, 8)}: ${t('workbench.day.completed', { n: session.completed })}${session.failed ? ` · ${t('workbench.day.failed', { n: session.failed })}` : ''}`,
                audience === 'personal' && session.lastRequest ? `  ${t('workbench.day.lastRequest')}: ${session.lastRequest}` : '',
                session.lastReply ? `  ${t('workbench.day.lastReply')}: ${session.lastReply}` : ''
            ].filter(Boolean).join('\n'))
        ].filter(Boolean).join('\n')),
        truncated ? t('workbench.day.truncated') : '',
        t('workbench.report.evidenceLimit')
    ].filter(Boolean).join('\n\n')
}
