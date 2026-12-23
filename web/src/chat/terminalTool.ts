const terminalToolNames = new Set(['Bash', 'CodexBash', 'exec_command', 'shell_command', 'run_shell_command'])

export function isTerminalExecutionTool(name: string): boolean {
    return terminalToolNames.has(name)
}
