// bun hub/scripts/benchmarkGeneralRecall.ts — fixed synthetic corpus, no model/network/disk database.
import { rankMemories } from '@hapi/protocol/memoryRank'
import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { GrowthStore } from '../src/store/growth'
import { notes, holdout } from './memoryScenarios'

const rules: [string, string, string, string][] = [
    ['移动端交互优先减少填写和点击，首屏只展示必要信息，详情按需展开', '移动端交互怎样设计', '手机页面太复杂怎么简化', '小屏幕信息太多，哪些内容该收起来'],
    ['智能建议只预测下一步，不能自动提交代码或发布，执行需要确认', '智能建议能自动提交代码吗', '猜到我要上线，可以直接发版吗', '预测到要合入代码要等我点头吗'],
    ['数据库查询优先使用默认库，多个数据源有歧义先确认', '数据库查询默认选哪个库', '没说连哪个库，多个连接怎么办', '查数时两个数据源都像目标，能猜吗'],
    ['数据库访问授权长期有效，直到手动撤销', '数据库访问授权有效期', '查库权限多久到期', '数据源的访问权会过期吗'],
    ['订单退款原路退回，到账时间通常为三个工作日', '订单退款到账时间', '退钱多久能收到', '退费几天能入账'],
    ['每周自动备份上传的文件，副本保留三十天', '文件备份保留多久', '文件副本什么时候清理', '存档的备份多长时间删除'],
    ['会议开始前十分钟发送提醒，不重复通知', '会议提醒提前多久', '开会前几分钟会通知', '开会会反复提醒吗'],
    ['出差报销需要提供发票和行程单', '出差报销需要哪些资料', '差旅费用申请要什么材料', '报销差旅费要附上哪些票据'],
    ['新员工入职先申请邮箱，再开通内部系统账号', '新员工入职先做什么', '新人报到先申请什么', '刚入职要先开账号还是邮箱'],
    ['快递包裹丢失后联系客服申请赔偿', '快递包裹丢失怎么办', '货物遗失了找谁索赔', '快件不见了怎么办'],
    ['客服工单按紧急程度排序，严重故障优先处理', '客服工单怎么排序', '支持单先处理哪个级别', '紧急的故障单怎么办'],
    ['每月最后一个工作日导出销售报表', '销售报表导出时间', '月度销售统计什么时候下载', '销售报告哪天生成'],
    ['生产环境更新前必须先做备份，失败后回滚', '生产环境更新失败怎么办', '线上部署出错应该回退吗', '正式环境升级之前要做什么'],
    ['团队周报只写成果和风险，省略过程细节', '团队周报写哪些内容', '每周总结需要写过程吗', '周度汇报要包含哪些重点'],
    ['客户资料导出时隐藏电话号码和邮箱', '客户资料导出隐藏哪些内容', '下载客户名单要给手机号打码吗', '导出客户数据哪些字段需要脱敏'],
    ['Release notes should summarize changes and list known issues', 'Release notes known issues', 'What should the changelog include', 'How should we write release notes']
]
const unrelated = ['钢琴怎么调音', '怎样制作面包', '冰箱需要多少度', '介绍一下黑洞', '继续', '今天有多少订单',
    '数据库索引怎么设计', '数据库授权价格是多少', '会议室预订系统怎么安装', '手机电池续航差',
    '快递包裹重量限制', '员工离职如何交接', '订单退款支持什么货币', '发票抬头怎么修改', '客户资料的存储成本', '生产环境磁盘容量']
const samples: [string, number][] = [...rules.flatMap((r, i) => r.slice(1).map((q): [string, number] => [q, i])),
    ...unrelated.map((q): [string, number] => [q, -1])]

for (const [name, entries, cases] of [['general', rules.map(r => r[0]), samples], ['prior', notes, holdout]] as const) {
    const db = new Database(':memory:')
    const store = new GrowthStore(db, '')
    const owner = { namespace: 'bench', workspaceId: 'local', userId: 1 }
    const project = { machineId: 'local', path: '/fixture' }
    const context = { path: project.path }
    store.apply(owner, { action: 'enable', enabled: true })
    store.apply(owner, { action: 'retrieval', backend: 'local', auto: true })
    for (const text of entries) assert(store.apply(owner, { action: 'remember', project, scope: 'project', text }, Date.now(), context), text)
    assert.equal(store.view(owner).retrieval?.active, entries.length)
    for (const mode of ['mcp', 'auto'] as const) {
        const times: number[] = []
        const misses: number[] = [], falseHits: number[] = []
        const changes = () => db.query<{ n: number }, []>('SELECT total_changes() n').get()!.n
        const start = changes()
        let wrong = 0, positives = 0, exact = 0
        const cpu = process.cpuUsage()
        for (const [i, [query, target]] of cases.entries()) {
            const t = performance.now()
            const result = await store.recall(owner, project, context, query, mode)
            times.push(performance.now() - t)
            assert(result, query)
            if (target < 0) {
                if (result.items.length) falseHits.push(i)
            } else {
                positives++
                if (result.items[0]?.text !== entries[target]) {
                    misses.push(i)
                    if (result.items.length) wrong++
                } else if (name === 'general' && i % 3 === 0) exact++
            }
        }
        const usage = process.cpuUsage(cpu)
        times.sort((a, b) => a - b)
        console.log(JSON.stringify({ name, mode, top1: positives - misses.length, positives, exact, wrong,
            negatives: cases.length - positives, falseHits, misses, p95: +times[Math.ceil(times.length * .95) - 1].toFixed(2),
            cpuMs: Math.round((usage.user + usage.system) / 1000), sqliteChanges: changes() - start }))
        assert.equal(falseHits.length, 0, name + '/' + mode + ' unexpected negative hit')
        assert(positives - misses.length >= (name === 'general' ? 45 : 16), name + '/' + mode + ' top-1 regression')
    }
    db.close()
}

// Transfer set: rank-only, independent wording. Report errors rather than
// including them in the SQLite fixture's denominator.
const transfer = [
    ['采购申请超过五千元需要部门经理审批','采购申请多少钱以上需要审批','买东西超预算需要谁审核','采购系统如何更改头像'],
    ['设备借用要登记编号，归还时检查外观','设备借用需要登记什么','借走设备前要填什么','设备借用怎么收费'],
    ['周末门店营业时间比平日晚一个小时','周末营业时间怎么变','星期天店里几点开门','门店附近好停车吗'],
    ['新客户首次签约须提供营业执照复印件','新客户签约需要什么文件','第一次签合同带哪些资料','客户签约后有折扣吗'],
    ['导入商品清单时用商品编号去重','导入商品清单怎么去重','上传商品时如何避免重复','商品清单如何打印'],
    ['文件上传失败后自动重试两次','文件上传失败能重试吗','传文件出错会再试几回','上传文件都支持什么格式'],
    ['每周五下班前提交考勤异常说明','考勤异常说明提交时间','打卡不对应该几号上报','考勤机坏了怎么修'],
    ['在线培训结束后通过邮件发送证书','在线培训证书怎么发','上完网课在哪里领证明','在线培训要花多少钱'],
    ['会议纪要要标明负责人和截止日期','会议纪要包含什么','会后总结要写谁来跟进吗','会议预订价格怎么算'],
    ['导出订单之前先把客户地址脱敏','导出订单前如何处理地址','下载订单需要给地址打码吗','订单最多能导出几行'],
    ['服务异常先查看网关日志，再确认缓存状态','服务异常先查什么','排障时先检查 gateway 的 log 吗','网关支持哪些加密算法'],
    ['共享文档只有创建者可以修改权限','共享文档谁能修改权限','共享文件谁能调整访问权','共享文档多久到期']
]
const items = transfer.map(([text], id) => ({ id: String(id), text, state: 'active' as const, scope: 'project' as const,
    revision: 1, seen: 1, quotes: 0, lastSeen: 1 }))
const hits = [0, 0, 0]
for (const [i, [, ...queries]] of transfer.entries()) {
    for (const [j, q] of queries.entries()) {
        const hit = rankMemories(items, q).find(a => a.confident)
        if (j === 2 ? !!hit : hit?.item.id === String(i)) hits[j]++
    }
}
console.log(JSON.stringify({ name: 'transfer', mode: 'rank', perGroup: transfer.length,
    direct: hits[0], paraphrase: hits[1], falseHits: hits[2] }))
assert(hits[0] === transfer.length && hits[1] >= 4 && hits[2] <= 4)
