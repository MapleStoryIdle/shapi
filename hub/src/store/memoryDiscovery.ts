import { transientMemory, type GrowthObservation } from '@hapi/protocol/schemas'

export function ignoreObservation(observation: GrowthObservation) {
    if (transientMemory(observation.text)) return true
    if (/^\s*(?:请)?(?:会话|目录|项目|全局)?(?:记住|记一下|remember)[:：]/i.test(observation.text)) return true
    return observation.kind === 'preference' &&
        /^(?:好的?|可以|继续|试试|直接执行|开始吧|就这样|先这样|按这个方案)[。！. ]*$/.test(observation.text)
}
