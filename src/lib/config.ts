// Public non-secret configuration for Mongol CC Mobile (iOS & Android).
// NEVER embed GEMINI_API_KEY, SUPABASE_SERVICE_ROLE_KEY, OTP_PEPPER, or RESEND_API_KEY here.
export const APP_CONFIG = {
  apiBase: 'https://vzgypszqoamcnxhxurcw.supabase.co/functions/v1/smart-handler',
  supabaseAnonKey: 'sb_publishable_92i1E8GkL_wEyIXFqMbDlw_U25XUpc-',
  appName: 'Mongol CC',
  version: '1.0.0',
  plans: [
    { id: 'pro_monthly', label: '1 сар', days: 30, priceMnt: 9900, badge: '', recommended: false },
    { id: 'pro_quarterly', label: '3 сар', days: 90, priceMnt: 24900, badge: '-16% ХЭМНЭХ', recommended: true },
  ],
  referralBonusDays: 7,
  bankAccounts: [
    { bankName: 'Хаан Банк', account: 'MN690005005021707485', shortAccount: '5021707485', holder: 'Оюунтүлхүүр Алтанбагана' },
    { bankName: 'ХХБ (TDB)', account: 'MN910004004005908007', shortAccount: '4005908007', holder: 'Оюунтүлхүүр Алтанбагана' },
  ],
  supportUrl: 'https://t.me/mongolcc_support',
  quickSites: [
    { label: 'YouTube', url: 'https://m.youtube.com' },
    { label: 'TED', url: 'https://www.ted.com/talks' },
    { label: 'Coursera', url: 'https://www.coursera.org' },
    { label: 'Khan Academy', url: 'https://www.khanacademy.org' },
    { label: 'Vimeo', url: 'https://vimeo.com/watch' },
    { label: 'Хайх', url: 'https://www.google.com' },
  ],
} as const;

export interface SubtitlePrefs {
  enabled: boolean;
  bilingual: boolean;
  autoTranslate: boolean;
  fontSize: number;
  bottomOffset: number;
  syncOffset: number;
}

export const DEFAULT_PREFS: SubtitlePrefs = {
  enabled: true,
  bilingual: false,
  autoTranslate: true,
  fontSize: 17,
  bottomOffset: 22,
  syncOffset: 0,
};
