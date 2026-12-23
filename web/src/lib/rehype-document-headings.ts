type Node = {
    tagName?: string
    type: string
    value?: string
    properties?: Record<string, unknown>
    children?: Node[]
}

function text(node: Node): string {
    return node.type === 'text' ? node.value ?? '' : node.children?.map(text).join('') ?? ''
}

/** Generate stable, Unicode-aware section anchors, scoped to each rendered document. */
export default function rehypeDocumentHeadings() {
    return (tree: Node) => {
        const used = new Set<string>()
        function visit(node: Node) {
            if (node.tagName && /^h[1-6]$/.test(node.tagName)) {
                const base = text(node).trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-')
                if (base) {
                    let anchor = base
                    for (let n = 1; used.has(anchor); n++) anchor = `${base}-${n}`
                    used.add(anchor)
                    // Use a scoped data attribute instead of document-global IDs.
                    node.properties = { ...node.properties, dataDocumentAnchor: anchor }
                }
            }
            for (const child of node.children ?? []) visit(child)
        }
        visit(tree)
    }
}
