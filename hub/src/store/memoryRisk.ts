const highRiskQuery = /(?:生产环境|线上环境|生产库|线上库|(?:部署|上线|发布|deploy|release).{0,12}(?:生产|线上)|权限|鉴权|认证|授权|密钥|凭证|credential|database\s*(?:写|改|删)|数据库\s*(?:写|改|删)|删除|清空|回滚|rollback|rm\s+-rf|drop\s+table|delete\s+from)/i
const mutatingNote = /(?:生产环境|线上环境|生产库|线上库|(?:部署|上线|发布|deploy|release).{0,12}(?:生产|线上)|鉴权|认证|授权|密钥|凭证|credential|database\s*(?:写|改|删)|数据库\s*(?:写|改|删)|删除|清空|回滚|rollback|rm\s+-rf|drop\s+table|delete\s+from)/i

/** High-impact memories may be searched, but are not silently injected. */
export function blocksAutomaticMemory(query: string, note: string) {
    return highRiskQuery.test(query) || mutatingNote.test(note)
}
