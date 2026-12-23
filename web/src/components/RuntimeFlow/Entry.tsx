import { createContext, lazy, Suspense, useContext, useMemo, useState, type ReactNode } from 'react'
import type { FlowSource } from './flow'

const Page = lazy(() => import('./RuntimeFlow'))
type Handle = { open: () => void; close: () => void; visible: boolean; title: string; id: string }
const Context = createContext<Handle | null>(null)
export const useOpenRuntime = () => useContext(Context)?.open

export function RuntimeProvider({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
    const [active, setActive] = useState<string>()
    const value = useMemo(() => id ? {
        id, title, visible: active === id, open: () => setActive(id), close: () => setActive(undefined)
    } : null, [id, title, active])
    return <Context.Provider value={value}>{children}</Context.Provider>
}

// Mount beside the reducer, not the header. Neither source needs an extra
// subscription or to derive a second timeline while the dialog is closed.
export function RuntimeSlot(source: FlowSource) {
    const context = useContext(Context)
    return context?.visible ? <Suspense fallback={null}>
        <Page key={context.id} source={source} title={context.title} close={context.close} />
    </Suspense> : null
}
