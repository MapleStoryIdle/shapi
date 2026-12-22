import type { I18nContextValue } from '@/lib/i18n-context'

// Index labels and common synonyms, never the current value of a field
// (e.g. API credentials). Group and control names may be searched together.
export function searchSettings(query: string, t: I18nContextValue['t']) {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const group = (...titles: string[]) => (label: string, aliases = '', ...nested: string[]) => {
        if (!terms.length) return true
        const text = [...titles, label, ...nested].map(key => t(key)).join(' ').toLowerCase() + ' ' + aliases
        return terms.every(term => text.includes(term))
    }
    const chat = group('settings.chat.title')
    const sessions = group('settings.group.sessions')
    const advanced = group('settings.group.sessions', 'settings.advanced.title')
    const display = group('settings.group.appearanceAndLanguage')
    const assistant = group('prediction.group')
    const services = group('settings.group.integrations')
    const devices = group('settings.group.devices')
    const security = group('settings.group.security')
    const about = group('settings.about.title')
    return {
        searching: terms.length > 0,
        chat: {
            tools: chat('composer.tools.title', '工具栏 快捷按钮 工具栏设置 自定义 手机 电脑 toolbar shortcuts pin permission', 'composer.attach', 'composer.skills.title', 'misc.permissionMode', 'composer.scheduleSend', 'plugins.terminal.title', 'composer.tools.web', 'scratchlist.title', 'promptLibrary.title', 'composer.planMode', 'composer.goalMode'),
            followUp: chat('settings.chat.codexFollowUpMode', '排队 插话 立即发送', 'composer.queue', 'composer.steer'),
            enter: chat('settings.chat.enterBehavior', 'enter', 'settings.chat.enterBehavior.send', 'settings.chat.enterBehavior.newline'),
            timeout: chat('commandWatch.settings.title', '命令 超时 timeout', 'commandWatch.settings.autoStop')
        },
        sessions: {
            daily: sessions('workbench.tab.daily', '日报 周报 提醒 生成时间 钉钉 dws daily brief'),
            shortcuts: sessions('shortcuts.title', '快捷方式 totp 验证码 json csv dataview', 'mfa.title', 'dataView.title'),
            range: sessions('settings.display.sessionDisplayRange', '天数'),
            cleanup: sessions('cleanup.title', '清空 删除'),
            preview: advanced('settings.display.sessionPreviewLimit'),
            recent: advanced('settings.display.kanbanRecentMinutes', '看板'),
            remove: advanced('settings.display.kanbanRecentAutoRemove', '看板 kanban'),
            active: advanced('settings.display.activeSessionsOnly'),
            status: advanced('settings.display.sessionListStatus', '详细 状态 detailed')
        },
        display: {
            theme: display('settings.display.appearance', '主题 theme 暗色 深色 浅色 oled dark light'),
            language: display('settings.language.label', 'english 中文 简体中文 language'),
            font: display('settings.display.fontSize', '字号 聊天字体 font'),
            listFont: display('settings.display.sessionListFontSize', '字号 字体大小 列表字体 font')
        },
        assistant: {
            growth: assistant('growth.title', '项目记忆 学习 经验 习惯 目录 Git memory learning nightly', 'growth.nightly', 'prediction.learn'),
            prediction: assistant('prediction.title', 'token 用量 预测 夜间学习 nightly', 'prediction.enabled',
                'prediction.nightlyUsage', 'prediction.style', 'prediction.prefetch', 'prediction.projects'),
            optimize: assistant('textApi.optimize'),
            library: assistant('promptLibrary.title', '提示词库'),
            api: assistant('textApi.title', '模型 model')
        },
        devices: {
            runner: devices('features.runner', '设备 机器 安装 machine install'),
            resources: devices('features.resources', '内存 自动休眠 睡眠 CPU sleep memory')
        },
        security: {
            credentials: security('plugins.credentials', '凭证 凭据 密钥 账号 密码 授权 token password vault credentials'),
            mfa: security('mfa.title', '验证码 双因素 totp')
        },
        services: {
            bark: services('plugins.notifications.title', 'bark 推送 消息'),
            dingTalk: services('settings.dingtalk.title', 'dingtalk'),
            wechat: services('settings.wechat.title', 'wechat')
        },
        about: {
            reload: about('settings.about.forceRefresh', '更新 update pwa'),
            website: about('settings.about.website', 'github'),
            version: about('settings.about.appVersion'),
            protocol: about('settings.about.protocolVersion')
        }
    }
}

export function anyMatch(...groups: Record<string, boolean>[]) {
    return groups.some(group => Object.values(group).some(Boolean))
}
