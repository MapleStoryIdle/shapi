import { normalized } from '@hapi/protocol/memoryRank'
import { actionWording } from './memoryAction'

// Hard requirements apply to original notes even in reviewed search.
// They never boost ranking or relax automatic injection thresholds.
const properties: [RegExp, RegExp][] = [
    [/上限|最多|最大数量/, /上限|最多|最大|不超过|至多|不限|无限制|(?:仅|只取|只显示).{0,5}[\d一二三四五六七八九十]/],
    [/(?:多少|几)个$/, /[\d一二三四五六七八九十百千万两零]\s*个|不限|无限制/],
    [/(?:多少|几)\s*(?:像素|px)/, /\d+\s*(?:像素|px)/],
    [/高度|多高/, /高度|高为|高\s*\d|\d+\s*[x×*]\s*\d+/],
    [/宽度|多宽/, /宽度|宽为|宽\s*\d|\d+\s*[x×*]\s*\d+/],
    [/尺寸|分辨率/, /尺寸|分辨率|\d+\s*[x×*]\s*\d+/],
    [/哪(?:个|些)群/, /群聊|群组|群号|群名|群里|[\u3400-\u9fff]群/],
    [/哪些选项|哪些类型|哪几种/, /选项|类型|可选|分别|包括|分为|例如|、/],
    [/支持哪些/, /支持|可选|包括|分别|接入|提供|分为|例如|、|厂商有|供应商有/],
    [/(?:数据库|线上库|生产库|连接).{0,8}(?:写入|可写|能写)/, /只读|读写|可写|写入|写操作|写权限|禁止写/]
]

// Don't answer "检查付款状态吗" with "检查发票状态" just because both
// contain 检查 and 状态. Only constrain short, explicit objects.
function requestedObject(query: string): string | undefined {
    const object = query.match(/(?:几|多少)(?:个|条|张|本|份|种)([\u3400-\u9fff]{2,8}?)[呢吗]?$/)?.[1]
        ?? query.match(/(?:检查|记住|隐藏|通知|发送)([\u3400-\u9fff]{2,10})[呢吗]$/)?.[1]
        ?? query.match(/的([\u3400-\u9fff]{2,4})时间(?:有|是)?(?:多久|多长)$/)?.[1]
    if (!object || /^(?:与|跟|和)|怎么|如何|什么|哪些|多少|几个|时候|可以|是否|支持|上限|哪里|多久|以后|之后|中心|有关/.test(object)) return
    const noun = object.split('的').at(-1)!.replace(/^(?:常用|上次|所有)/, '')
    return noun.length >= 2 && noun.length <= 6 ? actionWording(normalized(noun)) : undefined
}

export function missingProperty(query: string) {
    const required = properties.filter(([ask]) => ask.test(query))
    const key = requestedObject(query)
    return (note: string) => {
        if (key && !actionWording(normalized(note)).includes(key)) return true
        if (!required.length) return false
        const text = note.normalize('NFKC').toLowerCase()
        return required.some(([, evidence]) => !evidence.test(text))
    }
}

const facets: [RegExp, RegExp][] = [
    // A bare "X 多少" asks for a measurable value. A note that merely
    // repeats X (for example, an expiry rule) is not an answer unless it
    // contains a quantity or an explicit count/limit.
    [/(?:[\u3400-\u9fff]{2,12})(?:有|是)?多少$/, /[\d一二三四五六七八九十百千万两零]+\s*(?:个|条|张|份|人|次|分|元|块|天|周|月|年|小时|分钟|秒|%|百分之)?|数量|总数|上限|不限|若干/],
    [/几点/, /\d{1,2}[:点时]|[一二三四五六七八九十两]点/],
    [/什么时候|哪一?[年月天]|日期|(?<!多长)时间$/, /[\d一二三四五六七八九十两每上下本当今明去]\s*[年月日点时周天]|[年月][底初末]|日期|[前后]\s*[\d一二三四五六七八九十两]|之前|之后|[0-9]:[0-9]|[早上下]午|期间|以前|以后|(?:退出|打开|离开|登录|开始|完成|结束).{0,12}[前后时]/],
    [/谁(?:来|负责|签|审批|处理)|负责人|经办人|归谁|找谁|由谁/, /负责|经办|签字|审批|归属|部门|团队|由.{2,}|交给|管理员|主管|经理|组长|专员/],
    [/在哪(?:里|儿|个)|哪个(?:目录|页面|文件夹)|什么位置|存放在/, /入口|位置|路径|目录|文件夹|地址|导航|菜单|界面|链接|面板|后台|平台|位于|坐落|存放|放在|[左右上下][侧方角]|[左右][上下]|在.{2,}|[a-z0-9]\/[a-z]/i],
    [/价格|售价|多少钱|收费|费用$|多少费用|收入$/, /免费|面议|按.{1,6}计费|(?:\d|[一二三四五六七八九十百千万两])[\d.,万千百多余 ]{0,8}(?:[元块万千]|美元|人民币|港币)|[¥￥$]\s*\d/],
    [/百分之多少|百分比|占比|比例/, /%|占比|比例|百分之|分之|[一二三四五六七八九十]成/],
    [/权限|授权/, /权限|授权|准入|允许|有权|访问权/],
    [/超时|时限/, /超时|时限|timeout|\d+\s*(?:ms|s\b|毫秒|秒|分钟)/i],
    [/重试|重跑/, /重试|重跑|再试|retry|补偿/i],
    [/版本号|哪个版本|什么版本/, /版本|v?\d+\.\d+/i],
    [/名称|名字|命名|叫什么/, /名称|名字|命名|称为|叫|名为|前缀|后缀|开头|结尾/],
    [/哪[个款种家].{0,8}好|比较好|最好用|推荐/, /推荐|建议|不错|比较好|最好|首选|优先|性价比|更好|比较|选择/],
    [/型号|规格/, /型号|规格|[a-z]\d|\d[a-z]/i],
    [/原因|为什么|为何/, /原因|因为|导致|引起|由于|造成|源于|有关|所以|引发/],
    [/英文|英语/, /英文|英语|[a-z]{2,}/i]
]
const question = /[?？]|怎么|怎样|如何|是否|什么|哪|几|多少|多长|多久|多大|多高|谁|何时|为什么|吗|要不要|能不能|有没有|算不算/
// A terse keyword lookup isn't a request for unsolicited context. Only
// natural questions/instructions can use the extra automatic evidence path.
export function conversationalRequest(query: string) {
    return question.test(query) || /请|帮我|不要|别再|需要|应该|能否|会不会/.test(query)
}
const units = /(?:多少|几)(?:个)?(人|次|张|条|位|份|集|台|座|星|字|种|架|厘米|米|毫安|分贝|公斤|千克)/
const qualifier = /(?:\d{4}(?=[年款])|\d+(?:\.\d+)?(?:寸|英寸|gb|cm)|\bv\d+(?:\.\d+)+\b)/g
const demand = /多长时间|什么时候|多少钱|多[久重高大]|时间|日期|的话|最好|有关|相关|查看|关于|查询|说明|记忆|哪个好|哪[家个]最好|为什么|能不能|要不要|算不算|有没有|一[共有]|多少|怎么|如何|怎样|在哪个|哪[个些里一种款家]|什么|是否|需要|办理|最快|应该|可以|默认|统一|之前|之后|我们|咱们|这个|一下|帮我|请问|[的吗呢了]/g

export function memoryQuestion(query: string, lookup = false) {
    // A long preamble before an explicit lookup isn't a list of constraints.
    const asks = question.test(query)
    const request = asks ? query : query.replace(/^(?:.*[,，。])?\s*(?:请)?(?:找一下|查找|搜索|检索|关键词[：:])/, '')
    const line = actionWording(normalized(request)).trim().replace(/["“”「」『』]/g, '').replace(/[?？。!]+$/, '')
    const required = facets.filter(([pattern]) => pattern.test(line))
    const unit = line.match(units)?.[1]
    // Keep the subject, but don't require the question's filler verb to
    // occur literally when the answer supplies a count with the same unit.
    const subject = lookup || /最多|上限|最大数量/.test(line)
        ? line.replace(/(?:能|可)?(?:放|展示|显示|配置)?(?:多少|几)个$/, '') : line
    const fixed = line.match(qualifier) ?? []
    const failure = /失败|出错|报错|异常|故障/
    const asksFailure = failure.test(line)
    // "X 的 Y 是什么" / "X 怎么 Y": don't discard a short but essential
    // field or verb when subtracting the common subject.
    const focus = line.match(/(?:的|\s)([\u3400-\u9fff]{2,8})(?:是(?:什么|多少|谁)|叫什么)$/)?.[1]
        ?? line.match(/(?:怎么|如何|怎样)([\u3400-\u9fff]{2,6})$/)?.[1]
    const specific = focus && !required.length && !/^(?:操作|处理|解决|排查|办理|使用|设置|安排|情况)$/.test(focus)
        ? Array.from({ length: focus.length - 1 }, (_, i) => focus.slice(i, i + 2)) : []
    const parts = subject.replace(demand, ' ').match(/[a-z][a-z0-9_-]+|[\u3400-\u9fff]{2,}/g) ?? []
    // One identifier is one topic, however long its spelling. Otherwise a
    // table name alone can outweigh an entirely missing field name.
    const size = parts.reduce((n, part) => n + (/^[a-z]/.test(part) ? 2 : part.length), 0)
    return (note: string, keyword: boolean, minimumSpans: 0 | 1 | 2 = 0) => {
        const text = actionWording(normalized(note))
        if (text.includes(line)) return true
        if (required.some(([, evidence]) => !evidence.test(text))) return false
        if (fixed.length && text.match(qualifier) && fixed.some(value => !text.includes(value))) return false
        if (unit && !text.includes(unit) && !/不限|无限制/.test(text)) return false
        if (!parts.length) return !minimumSpans
        if (!keyword && !minimumSpans) return true
        // "A failed, should I do B?" is not corroborated by a normal A → B workflow.
        if (minimumSpans && asksFailure && !failure.test(text)) return false
        if (specific.length && !specific.some(term => text.includes(term))) return false
        // Ignore boilerplate overlap ("多长时间", "多少钱"). If only a
        // single span remains shared, the rest of the question needs its
        // own evidence, e.g. a unit, a date or a location.
        let spans = 0
        let missing = 0
        for (const part of parts) {
            if (/^[a-z]/.test(part)) {
                if (text.includes(part)) spans++
                else missing += 2
                continue
            }
            let end = -1
            missing += part.length
            for (let i = 1; i < part.length; i++) {
                if (!text.includes(part.slice(i - 1, i + 1))) continue
                // Adjacent runs can be separated in the note ("检查服务健康"
                // vs "检查健康"); overlapping character pairs remain one run.
                if (i - 1 > end || (lookup && !minimumSpans && i - 1 === end)) spans++
                missing -= end === i ? 1 : 2
                end = i + 1
            }
        }
        if (!spans || spans < minimumSpans) return false
        if (spans >= 2) return missing <= size * 0.7
        // In a terse lookup ("X 利率"), even two missing characters
        // can be the entire requested property. Natural questions have
        // more filler, especially when a facet has already been verified.
        return missing < (asks ? 3 : 2) || missing < size / 3 ||
            (missing <= (asks ? 6 : 3) && (!!unit || required.length > 0))
    }
}
