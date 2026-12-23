import { enclosing, isName, parameters, type Point, type Token, type Unit } from './syntax'
import type { Query } from './query'

type Method = { at: number; types: string[]; body: number; inheritable: boolean }
type JavaType = Point & { name: string; full: string; parents: string[]; body: number; methods: Method[] }
type Model = { pkg: string; imports: Map<string, string>; types: JavaType[] }
const qualify = (m: Model, name: string) => name.includes('.') ? name : m.imports.get(name) ?? m.pkg + name
const primitive: Record<string, string> = { long: 'Long', int: 'Integer', boolean: 'Boolean', double: 'Double', float: 'Float' }
const boxed = (s: string) => Object.hasOwn(primitive, s) ? primitive[s] : s

function signature(params: string[][]) {
    return params.map(words => {
        const generic = words.indexOf('<')
        const type = generic === -1 ? words.slice(0, -1) : words.slice(0, generic)
        const name = type.filter(isName).at(-1) ?? '?'
        return name + (words.includes('[') ? '[]' : '')
    })
}

function model(unit: Unit): Model {
    const t = unit.tokens
    const m: Model = { pkg: '', imports: new Map(), types: [] }
    const owners = new Map<number, JavaType>()
    for (let i = 0; i < t.length; i++) {
        const { word, scope } = t[i]
        if (word === 'package' || word === 'import') {
            let end = i + 1
            while (end < t.length && t[end].word !== ';') end++
            const path = t.slice(i + 1, end).map(p => p.word).join('')
            if (word === 'package') m.pkg = path + '.'
            else m.imports.set(t[end - 1].word, path)
            i = end
            continue
        }
        if (['class', 'interface', 'record', 'enum'].includes(word) && isName(t[i + 1]?.word)) {
            const name = t[i + 1].word
            let body = i + 2
            const parents: string[] = []
            let parent = false
            let depth = 0
            for (; body < t.length && body - i < 256 && t[body].word !== '{'; body++) {
                const token = t[body].word
                if (token === '<') depth++
                if (token === '>') depth--
                if (depth) continue
                if (token === 'extends' || token === 'implements' || (token === ',' && parents.length)) parent = true
                else if (parent && isName(token)) {
                    let base = token
                    while (t[body + 1]?.word === '.' && isName(t[body + 2]?.word)) {
                        base += '.' + t[body + 2].word
                        body += 2
                    }
                    parents.push(qualify(m, base))
                    parent = false
                }
            }
            if (t[body]?.word !== '{') continue
            const owner: JavaType = { unit, at: i + 1, full: m.pkg + name, name, parents, body, methods: [] }
            owners.set(body, owner)
            m.types.push(owner)
            continue
        }
        const owner = owners.get(scope)
        if (!owner || !isName(word) || t[i + 1]?.word !== '(' || word === owner.name) continue
        if (!isName(t[i - 1]?.word) && !['>', ']'].includes(t[i - 1]?.word)) continue
        if (['new', 'return', 'throw'].includes(t[i - 1].word)) continue
        const params = parameters(t, i + 1)
        if (!params) continue
        let end = t[i + 1].pair + 1
        if (t[end]?.word === 'throws') {
            while (end < t.length && ![';', '{'].includes(t[end].word)) end++
        }
        if (![';', '{'].includes(t[end]?.word)) continue
        let inheritable = true
        for (let j = i - 1; j > scope && j > i - 64 && ![';', '{', '}'].includes(t[j].word); j--) {
            if (['static', 'private'].includes(t[j].word)) inheritable = false
        }
        owner.methods.push({ at: i, types: signature(params), body: t[end].word === '{' ? end : -1, inheritable })
    }
    return m
}

function binding(t: Token[], owner: JavaType, at: number, name: string) {
    const scopes = enclosing(t, at)
    const method = owner.methods.find(item => scopes.has(item.body))
    let field: number | undefined
    let local: number | undefined
    for (let i = owner.body + 1; i < t[owner.body].pair; i++) {
        if (t[i].word !== name || !scopes.has(t[i].scope) || !isName(t[i - 1].word)
            || ![';', '=', ',', ')'].includes(t[i + 1]?.word) || ['return', 'throw', 'new'].includes(t[i - 1].word)) continue
        if (t[i].scope !== owner.body) {
            if (i < at) local = i
        } else if ([')', ','].includes(t[i + 1].word)) {
            if (method && i > method.at && i < method.body) local = i
        } else field = i
    }
    const index = local ?? field
    if (!index) return undefined
    const type = t[index - 1].word
    return { at: index, type: type === 'var' && t[index + 2]?.word === 'new' ? t[index + 3]?.word : type }
}

function matchesArgs(query: Query, methods: Method[], types: string[] | undefined, override: boolean) {
    if (!types) return methods
    const sameArity = methods.filter(m => m.types.length === types.length)
    if (override) return sameArity.filter(m => m.inheritable && m.types.every((type, i) => type === types[i]))
    if (!sameArity.length) return []
    const exact = sameArity.filter(m => m.types.every((type, i) => type === types[i]))
    if (exact.length) return exact
    const possible = sameArity.filter(m => m.types.every((type, i) => types[i] === '?' || boxed(type) === boxed(types[i])))
    if (!possible.length || (types.includes('?') && sameArity.length > 1)) query.uncertain = true
    return possible.length ? possible : sameArity
}

export async function javaNavigation(query: Query, unit: Unit, at: number) {
    const { name, mode } = query.request
    const t = unit.tokens
    const origin = model(unit)
    const scopes = enclosing(t, at)
    const owner = origin.types.filter(type => scopes.has(type.body)).at(-1)
    const method = owner?.methods.find(m => m.at === at)
    const call = t[at + 1]?.word === '(' && t[at - 1]?.word !== 'new'
    const receiver = t[at - 1]?.word === '.' ? t[at - 2]?.word : undefined
    if (mode === 'definition' && owner && !receiver && !call) {
        const declared = binding(t, owner, at, name)
        if (declared) {
            query.add({ unit, at: declared.at })
            return
        }
    }
    const variable = receiver && owner && receiver !== 'this' ? binding(t, owner, at, receiver) : undefined
    const typeName = !call ? name : variable?.type ?? (receiver && receiver !== 'this' ? receiver : owner?.name)
    if (!typeName || !isName(typeName)) {
        query.uncertain = true
        return
    }
    const wanted = qualify(origin, typeName)
    const params = call ? parameters(t, at + 1) : undefined
    let types = method?.types ?? params?.map(parts => {
        if (parts.length !== 1) return '?'
        const value = parts[0]
        if (/^\d+[lL]$/.test(value)) return 'long'
        if (/^\d+$/.test(value)) return 'int'
        if (value.startsWith('"')) return 'String'
        if (value === 'true' || value === 'false') return 'boolean'
        return owner ? binding(t, owner, at, value)?.type ?? '?' : '?'
    })
    if (call && (!params || (!method && !receiver && !owner))) query.uncertain = true
    const models = new Map<Unit, Model>([[unit, origin]])
    const all = () => {
        for (const source of query.files.values()) {
            if (!models.has(source)) models.set(source, model(source))
        }
        return [...models.values()].flatMap(m => m.types)
    }
    if (!origin.types.some(type => type.full === wanted) || mode === 'implementation') await query.scan(typeName)
    const known = all()
    if (known.length > 256) {
        query.partial = true
        return
    }
    let roots = known.filter(type => type.full === wanted)
    if (!roots.length) {
        roots = known.filter(type => type.name === typeName)
        query.uncertain = true
    }
    if (roots.length !== 1 || (receiver && !variable && !['this'].includes(receiver) && !/^[A-Z]/.test(receiver))) query.uncertain = true
    const matching = (type: JavaType, override: boolean) => matchesArgs(query,
        type.methods.filter(m => type.unit.tokens[m.at].word === name), types, override)
    if (mode === 'implementation' && call) {
        const declarations = roots.flatMap(type => matching(type, false))
        if (declarations.length === 1) {
            types = declarations[0].types
            if (!declarations[0].inheritable) return
        } else if (declarations.length > 1) {
            query.uncertain = true
            types = undefined
        } else if (types?.includes('?')) {
            query.uncertain = true
            types = undefined
        }
    }
    const seen = new Set<JavaType>()
    let frontier = roots
    for (let depth = 0; frontier.length && depth < 8; depth++) {
        const next = new Set<JavaType>()
        for (const type of frontier) {
            if (seen.has(type)) continue
            if (seen.size >= 128) {
                query.partial = true
                return
            }
            seen.add(type)
            const skip = !depth && mode === 'super'
            if (!skip && !call && (mode !== 'implementation' || depth > 0)) query.add(type, type.full)
            const methods = !skip && call ? matching(type, mode !== 'definition' && depth > 0) : []
            for (const entry of methods) {
                if (mode === 'implementation' && (entry.body === -1 || !entry.inheritable)) continue
                query.add({ unit: type.unit, at: entry.at }, type.name + '.' + name + '(' + entry.types.join(', ') + ')')
            }
            if (mode === 'implementation') {
                // Follow subinterfaces and intermediate classes; leaf methods are still returned on a bounded scan.
                await query.scan(type.name)
                for (const child of all()) if (child.parents.includes(type.full)) next.add(child)
            } else if (skip || (call && !methods.length)) {
                for (const base of type.parents) {
                    await query.scan(base.split('.').at(-1)!)
                    for (const parent of all()) if (parent.full === base) next.add(parent)
                }
            }
        }
        frontier = [...next].filter(type => !seen.has(type))
    }
    if (frontier.length) query.partial = true
}
