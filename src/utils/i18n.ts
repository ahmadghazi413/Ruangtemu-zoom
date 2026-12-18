export type AppLang = 'id' | 'en';

export const LANG_STORAGE_KEY = 'ziiyou_lang';

export function tr(lang: AppLang, idText: string, enText: string): string {
  return lang === 'en' ? enText : idText;
}

export function getDateLocale(lang: AppLang): string {
  return lang === 'en' ? 'en-US' : 'id-ID';
}
