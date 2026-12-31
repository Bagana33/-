// Public non-secret configuration for Mongol CC Web Player.
// NEVER put GEMINI_API_KEY or SUPABASE_SERVICE_ROLE_KEY here!
export const APP_CONFIG = {
  apiBase: 'https://vzgypszqoamcnxhxurcw.supabase.co/functions/v1/smart-handler',
  supabaseAnonKey: 'sb_publishable_92i1E8GkL_wEyIXFqMbDlw_U25XUpc-',
  appName: 'Mongol CC Player',
  version: '1.0.0',
  plans: [
    { id: 'pro_monthly', label: '1 сар', days: 30, priceMnt: 9900 },
    { id: 'pro_quarterly', label: '3 сар', days: 90, priceMnt: 24900, badge: '-16% ХЭМНЭХ', recommended: true }
  ],
  referralBonusDays: 7,
  bankAccounts: [
    { bankName: 'Хаан Банк', account: 'MN690005005021707485', shortAccount: '5021707485', holder: 'Оюунтүлхүүр Алтанбагана' },
    { bankName: 'ХХБ (TDB)', account: 'MN910004004005908007', shortAccount: '4005908007', holder: 'Оюунтүлхүүр Алтанбагана' }
  ],
  supportUrl: 'https://t.me/mongolcc_support'
};
