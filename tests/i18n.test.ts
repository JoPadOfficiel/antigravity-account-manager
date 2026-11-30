import { describe, expect, it } from 'vitest';
import {
  detectLanguageFromLocale,
  getLanguageDisplayLabel,
  getMessages,
  resolveLanguage,
} from '../shared/i18n';

describe('i18n locale detection and translation dictionary', () => {
  it('detects zh-CN for Chinese system locales and en for non-Chinese locales', () => {
    expect(detectLanguageFromLocale('zh')).toBe('zh-CN');
    expect(detectLanguageFromLocale('zh-CN')).toBe('zh-CN');
    expect(detectLanguageFromLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(detectLanguageFromLocale('zh-TW')).toBe('zh-CN');
    expect(detectLanguageFromLocale('zh_HK')).toBe('zh-CN');

    expect(detectLanguageFromLocale('en-US')).toBe('en');
    expect(detectLanguageFromLocale('en-GB')).toBe('en');
    expect(detectLanguageFromLocale('ja-JP')).toBe('en');
    expect(detectLanguageFromLocale('de-DE')).toBe('en');
    expect(detectLanguageFromLocale('')).toBe('en');
    expect(detectLanguageFromLocale(undefined)).toBe('en');
  });

  it('respects explicit language overrides and resolves auto from OS locale', () => {
    expect(resolveLanguage('auto', 'zh-CN')).toBe('zh-CN');
    expect(resolveLanguage('auto', 'en-US')).toBe('en');
    expect(resolveLanguage('en', 'zh-CN')).toBe('en');
    expect(resolveLanguage('zh-CN', 'en-US')).toBe('zh-CN');
    expect(getLanguageDisplayLabel('zh-CN')).toBe('简体中文');
    expect(getLanguageDisplayLabel('en')).toBe('English');
  });

  it('maintains section and key parity between zh-CN and en dictionaries', () => {
    const zh = getMessages('zh-CN');
    const en = getMessages('en');

    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());

    for (const section of Object.keys(zh) as Array<keyof typeof zh>) {
      const zhSection = zh[section] as Record<string, unknown>;
      const enSection = en[section] as Record<string, unknown>;
      expect(Object.keys(zhSection).sort()).toEqual(Object.keys(enSection).sort());

      for (const key of Object.keys(zhSection)) {
        expect(typeof enSection[key]).toBe(typeof zhSection[key]);
        if (typeof zhSection[key] === 'string') {
          expect((zhSection[key] as string).trim().length).toBeGreaterThan(0);
          expect((enSection[key] as string).trim().length).toBeGreaterThan(0);
        }
      }
    }
  });
});
