/**
 * Advertise terminal capabilities without forcing ANSI into piped output.
 * Codex can add NO_COLOR later, when launching its own tool shells.
 */
export function configureNonInteractiveTerminalColors(env: NodeJS.ProcessEnv = process.env): void {
    env.TERM = env.TERM && env.TERM !== 'dumb' ? env.TERM : 'xterm-256color';
    env.COLORTERM ||= 'truecolor';
    clearForcedColors(env);
}

export function clearForcedColors(env: NodeJS.ProcessEnv): void {
    delete env.FORCE_COLOR;
    delete env.CLICOLOR_FORCE;
}

/**
 * Keep the user's explicit NO_COLOR preference authoritative.
 *
 * Compiled Bun binaries may inspect the inherited environment before the
 * TypeScript entrypoint runs, so the package launcher also applies this rule
 * before it execs the binary.  This function still protects source/dev runs
 * and child-process setup.
 */
export function normalizeColorEnvironment(env: NodeJS.ProcessEnv = process.env): void {
    if (env.NO_COLOR !== undefined) {
        clearForcedColors(env);
    }
}
