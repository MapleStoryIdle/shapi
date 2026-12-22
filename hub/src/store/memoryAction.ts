import { normalized } from '@hapi/protocol/memoryRank'

// Action evidence is taken from the note itself, never its generated profile.
// Keep the distinction between a negated capability ("不能置顶" answers
// "能否置顶") and a different operation ("自动隐藏" does not).
const pin = /置顶|(?:固定|钉)(?:在|到|于|至)?(?:列表|页面)?(?:顶部|顶端|首位|最上方|最[上前]面)/
const hide = /隐藏|消失|隐去|不(?:再|要)?(?:显示|展示)/
const add = /添加|新增(?!的|了|消息|记录|数据)/
const show = /展示|显示|呈现/
const where = /(?:在|从|去)哪|哪里|哪儿|哪个(?:页面|入口|位置)|什么位置/
const location = /(?:(?<!现)在|从|进入|打开|点击|选择|通过|前往).{1,20}(?:添加|新增)|设置页|菜单|面板|工具栏|按钮|[左右][上下]角|→/

const vendor = /供应商|提供商|服务商|厂商|厂家/
const preference = /偏好|记住|保存|保留|沿用|继承|上次|上回|记忆模型|模型记忆/
const defaults = /默认|首选|缺省/
const video = /视频|短片|影片/
const picture = /图片|配图|图像|照片|截图|张图/
const play = /播放|开播|自动播|连播/
const load = /加载|载入/
const availability = /接入|可选|包括|分别|、|支持(?!(?:自动)?(?:记住|保存|保留|沿用|切换|设置))/
const mediaTypes = [picture, video]
const mediaOperations = [play, load]

// Canonicalize only for question evidence; don't change index terms,
// identifiers, scoring thresholds, or what is sent to the embedding model.
export function actionWording(text: string) {
    return text.replace(pin, '置顶').replace(hide, '隐藏').replace(add, '添加').replace(show, '展示')
        .replace(vendor, '厂商').replace(video, '视频').replace(load, '加载')
}

// After excluding a distractor, "X 支持哪些厂商" must not promote a
// provider list for Y. Only anchor a short, explicit subject, not a preamble.
function subjectOf(focus: string) {
    const prefix = actionWording(normalized(focus))
        .split(/模型|厂商|视频|图片|配图|图像|播放|预?加载|默认|支持|接入|记住|保存|保留|沿用|上次/, 1)[0]
        .replace(/^(?:请问|重新|再次|打开|进入|重进|在|当)+/, '')
        .replace(/(?:是否|可以|能否|会不会|能不能|自动|提前|打开|进入|可|能|会|的|时|后|也|要)+$/, '')
    if (!/^[\u3400-\u9fff]{2,12}$/.test(prefix) || /如何|怎么|什么|哪|帮我|想知道|查找|检索|一下/.test(prefix)) return
    return prefix
}

function requestedFacet(focus: string): ((note: string) => boolean) | undefined {
    const wantsVendor = vendor.test(focus) || /模型.{0,10}哪几?家|哪几?家.{0,8}模型/.test(focus)
    const model = wantsVendor || focus.includes('模型')
    const remember = model && preference.test(focus)
    const wantsDefault = model && !remember && defaults.test(focus)
    const list = wantsVendor && !remember && /支持|接入|可选|哪些|哪几|哪家/.test(focus)
    const types = mediaTypes.filter(pattern => pattern.test(focus))
    const operations = types.length ? mediaOperations.filter(pattern => pattern.test(focus)) : []
    if (!wantsVendor && !remember && !wantsDefault && !operations.length) return
    const subject = subjectOf(focus)
    return note => {
        if (wantsVendor && !vendor.test(note) && !/由.{1,20}提供|[两三四五六七八九十\d]家.{0,8}模型/.test(note)) return false
        if (list && (preference.test(note) || defaults.test(note)) && !availability.test(note)) return false
        // Remembering the selected provider isn't remembering a model.
        if (model && !wantsVendor && !/模型(?!供应商|提供商|服务商|厂商|厂家)/.test(note)) return false
        if (remember && !preference.test(note)) return false
        if (wantsDefault && !defaults.test(note)) return false
        if (subject && !actionWording(normalized(note)).includes(subject)) return false
        if (!operations.length) return true
        // "预加载视频，播放音频" is not evidence for playing a video.
        // With a single object, a later clause may refer back to it:
        // "视频会加载，但不会播放".
        const mixed = (picture.test(note) && video.test(note)) || /音频|语音|音乐/.test(note)
        const clauses = mixed ? note.split(/[，,。；;！？\n]|并且?|同时|但是?/) : note.split(/[。；;！？\n]/)
        return operations.every(op => clauses.some(part => op.test(part) && types.some(type => type.test(part))))
    }
}

export function requestedAction(query: string): ((note: string) => boolean) | undefined {
    const focus = query.split(/而是|我要的是/).at(-1)!
    const wantsPin = pin.test(focus)
    const wantsHide = hide.test(focus)
    const wantsAdd = add.test(focus)
    const wantsShow = !wantsHide && show.test(focus)
    const facet = requestedFacet(focus)
    if (!wantsPin && !wantsHide && !wantsAdd && !wantsShow) return facet
    const needsLocation = wantsAdd && where.test(focus)
    return note => {
        if (wantsPin && !pin.test(note)) return false
        if (wantsHide && !hide.test(note)) return false
        if (wantsAdd && (!add.test(note) || (needsLocation && !location.test(note)))) return false
        // A hiding rule can answer "还显示吗". A pin or add instruction
        // alone cannot answer a question about what gets displayed.
        if (wantsShow && !show.test(note) && !hide.test(note) && (pin.test(note) || add.test(note))) return false
        return !facet || facet(note)
    }
}
