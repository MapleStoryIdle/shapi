export const memoryWriteInstruction = [
    'Use memory_suggest for reusable lessons and personal preferences. Choose scope in the same call using this conversation, not another model.',
    'Use memory_save only on explicit requests (exact text after 记住：). Honor explicit 会话/目录/项目/全局记住 scopes.',
    'For plain 记住： default to project; if another scope clearly fits, use memory_suggest instead for review. Never infer permission for global saves.',
    'Pending requires Growth Center review; never include secrets or raw logs.'
].join(' ')
