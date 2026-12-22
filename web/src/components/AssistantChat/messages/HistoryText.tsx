import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAssistantState } from '@assistant-ui/react'

type Watch = (visible: boolean) => void
const observers = new WeakMap<Element, { observer: IntersectionObserver; callbacks: Map<Element, Watch> }>()

function watch(node: HTMLElement, notify: Watch) {
    const root = node.closest('[data-testid="happy-thread-viewport"]')
    if (!root || typeof IntersectionObserver === 'undefined') return
    let group = observers.get(root)
    if (!group) {
        const callbacks = new Map<Element, Watch>()
        const observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
                callbacks.get(entry.target)?.(entry.isIntersecting)
            }
        }, { root, rootMargin: '1200px 0px' })
        group = { callbacks, observer }
        observers.set(root, group)
    }
    const { callbacks, observer } = group
    callbacks.set(node, notify)
    observer.observe(node)
    return () => {
        observer.unobserve(node)
        callbacks.delete(node)
        if (!callbacks.size) {
            observer.disconnect()
            observers.delete(root)
        }
    }
}

// Keep the outer message and every jump anchor mounted. Only detach the
// expensive Markdown renderer once its real height has been measured.
export function HistoryText({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    const [height, setHeight] = useState(0)
    const eligible = useAssistantState(({ thread, message, part }) =>
        thread.messages.length > 60 && !message.isLast && message.status?.type !== 'running'
        && part.type === 'text' && !/!\[|<img|```mermaid/i.test(part.text))
    useEffect(() => {
        const node = ref.current
        if (!eligible || !node) return
        return watch(node, visible => {
            if (visible) return setHeight(0)
            if (node.contains(document.activeElement) || node.querySelector('img,video,canvas,[aria-expanded=true]')) return
            const selection = window.getSelection()
            if (!selection?.isCollapsed && selection?.containsNode(node, true)) return
            // A drawer can scale the whole page. Intersection rectangles
            // include that transform; the placeholder needs unscaled CSS px.
            const measured = Number.parseFloat(getComputedStyle(node).height)
            if (measured > 0) setHeight(measured)
        })
    }, [eligible])
    if (!eligible) return children
    return <div ref={ref} className="flow-root min-w-0" data-offscreen={height ? '' : undefined}
        style={height ? { height } : undefined}>
        {height ? null : children}
    </div>
}
