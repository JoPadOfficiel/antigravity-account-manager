import type { ResolvedLanguage } from '../shared/types';

export function getWarmupMessages(lang: ResolvedLanguage) {
  return lang === 'zh-CN'
    ? { action: '预热', all: '预热已连接的账号', onSwitch: '切换账号后自动预热', running: '正在预热', ready: '模型已就绪', failed: '模型预热失败', restricted: '服务受限', hint: '对该账号当前模型发送一次简短请求，会使用额度。' }
    : { action: 'Warm up', all: 'Warm up connected accounts', onSwitch: 'Warm up after switching accounts', running: 'Warming up', ready: 'Model is ready', failed: 'Model warm-up failed', restricted: 'Service restricted', hint: 'Sends one short request to the account’s current model and uses quota.' };
}
