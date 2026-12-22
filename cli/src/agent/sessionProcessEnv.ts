/** Trace2 routes every descendant Git process to one session's private socket. */
export function clearGitPushTraceEnv(env: NodeJS.ProcessEnv): void {
    delete env.GIT_TRACE2_EVENT
    delete env.GIT_TRACE2_EVENT_BRIEF
    delete env.GIT_TRACE2_EVENT_NESTING
}

export function clearInheritedSessionEnv(env: NodeJS.ProcessEnv, target: 'runner' | 'session'): void {
    clearGitPushTraceEnv(env)
    delete env.HAPI_SESSION_ID
    // The Runner issues a fresh launch ID to each child; that child needs it for registration.
    if (target === 'runner') {
        delete env.HAPI_RUNNER_LAUNCH_ID
        delete env.HAPI_CLI_PLUGIN_HANDLE
    }
}
