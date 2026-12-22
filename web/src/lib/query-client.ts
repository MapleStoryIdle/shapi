import { QueryClient } from '@tanstack/react-query'

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 5_000,
            refetchOnWindowFocus: false,
            retry: 1,
        },
        mutations: {
            retry: 0,
            gcTime: 30_000,
        },
    },
})

// Large previews are reproducible. Drop inactive blobs immediately; allow
// a short back-navigation window for text. Active observers are unaffected.
queryClient.setQueryDefaults(['session-file-blob'], { gcTime: 0 })
for (const prefix of ['session-file', 'git-file-diff', 'codex-session-file', 'session-files-browser', 'session-files']) {
    queryClient.setQueryDefaults([prefix], { gcTime: 30_000 })
}
