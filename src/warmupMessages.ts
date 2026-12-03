import type { ResolvedLanguage } from '../shared/types';

export function getWarmupMessages(lang: ResolvedLanguage) {
  return lang === 'zh-CN'
    ? { action: '预热', all: '预热已连接的账号', schedule: '配额重置后自动预热', off: '关闭', accountDisabled: '已停用', disableAccount: '停用账号', enableAccount: '启用账号', fiveHour: '五小时额度重置', weekly: '每周额度重置', scheduleHint: '应用打开时，在官方 CLI 报告的重置时间后一分钟执行。可同时开启两种周期。', running: '正在预热', ready: '模型已就绪', failed: '模型预热失败', restricted: '服务受限', hint: '对该账号当前模型发送一次简短请求，会使用额度。' }
    : { action: 'Warm up', all: 'Warm up connected accounts', schedule: 'Warm up at quota reset', off: 'Off', accountDisabled: 'Disabled', disableAccount: 'Disable account', enableAccount: 'Enable account', fiveHour: '5-hour reset', weekly: 'Weekly reset', scheduleHint: 'Runs one minute after the reset reported by the official CLI, while the manager is open. Both windows can be enabled.', running: 'Warming up', ready: 'Model is ready', failed: 'Model warm-up failed', restricted: 'Service restricted', hint: 'Sends one short request to the account’s current model and uses quota.' };
}
