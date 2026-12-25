import { APP_SLUG } from './brand';
import { en, type Messages } from './locales/en';
import { zhCN } from './locales/zh-CN';

export type Locale = 'en' | 'zh-CN';
export const LOCALE_STORAGE_KEY = `${APP_SLUG}.locale`;

export function detectLocale(languages: readonly string[] = []): Locale {
  for (const language of languages) {
    const primary = language.trim().toLowerCase().split(/[-_]/)[0];
    if (primary === 'zh') return 'zh-CN';
    if (primary === 'en') return 'en';
  }
  return 'en';
}

function initialLocale(): Locale {
  if (typeof document === 'undefined') return 'en';
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === 'en' || stored === 'zh-CN') return stored;
  } catch {
    // Storage can be blocked even when the browser exposes localStorage.
  }
  return detectLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

class I18nState {
  private current = $state<Locale>(initialLocale());

  get locale(): Locale {
    return this.current;
  }

  get m(): Messages {
    return this.locale === 'zh-CN' ? zhCN : en;
  }

  /** Display numbers only. Export fields and number input values use their own formats. */
  decimal(value: number, digits: number): string {
    return value.toLocaleString(this.locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  setLocale(next: Locale): void {
    this.current = next;
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // The choice still applies for this session.
    }
    this.syncDocument();
  }

  toggleLocale(): void {
    this.setLocale(this.locale === 'en' ? 'zh-CN' : 'en');
  }

  syncDocument(): void {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = this.locale;
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    if (description) description.content = this.m.app.description;
  }
}

export const i18n = new I18nState();
