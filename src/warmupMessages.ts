import type { ResolvedLanguage } from '../shared/types';

export function getWarmupMessages(lang: ResolvedLanguage) {
  return lang === 'zh-CN'
    ? { action: '预热', all: '预热已连接的账号', schedule: '配额重置后自动预热', off: '关闭', fiveHour: '五小时额度重置', weekly: '每周额度重置', scheduleHint: '按照官方 CLI 报告的重置时间，在应用打开时执行。', running: '正在预热', ready: '模型已就绪', failed: '模型预热失败', restricted: '服务受限', hint: '对该账号当前模型发送一次简短请求，会使用额度。' }
    : { action: 'Warm up', all: 'Warm up connected accounts', schedule: 'Warm up at quota reset', off: 'Off', fiveHour: '5-hour reset', weekly: 'Weekly reset', scheduleHint: 'Runs while the manager is open, using the reset time reported by the official CLI.', running: 'Warming up', ready: 'Model is ready', failed: 'Model warm-up failed', restricted: 'Service restricted', hint: 'Sends one short request to the account’s current model and uses quota.' };
}
