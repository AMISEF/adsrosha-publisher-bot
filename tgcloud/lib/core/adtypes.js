// Ad types supported by the platform. Pure: no SDK imports.

export const AD_TYPES = {
  member: { code: 'member', label: 'ممبری', emoji: '👥', unit: 'هر عضو' },
  view: { code: 'view', label: 'ویویی', emoji: '👁', unit: 'هر ۱۰۰۰ بازدید' },
  daily: { code: 'daily', label: 'پست روزانه', emoji: '🗓', unit: 'هر کانال' },
  uploader: { code: 'uploader', label: 'آپلودری', emoji: '📥', unit: 'هر عضو' },
  tg_ads: { code: 'tg_ads', label: 'تلگرام ادز', emoji: '📣', unit: 'بودجه دلخواه' },
  proxy: { code: 'proxy', label: 'اسپانسری پروکسی', emoji: '🛡', unit: 'هر ۱۰۰۰ کانکشن در ساعت' },
};

/** Join-based types: delivered through per-publisher invite links, counted in the destination channel. */
export const JOIN_TYPES = ['member', 'uploader'];
/** Which media kind receives each join type. */
export const JOIN_MEDIA = { member: 'channel', uploader: 'bot' };
/** Types that run as placements (one medium posts or sponsors). */
export const PLACEMENT_TYPES = ['view', 'daily', 'proxy'];

export const GRADES = ['A', 'B', 'C'];
export const SLOTS = { day: 'پست روزانه', prenight: 'پست قبل از شبانه', night: 'پست شبانه' };

export const MEDIA_TYPES = {
  bot: 'ربات',
  channel: 'کانال',
  proxy: 'سرور پروکسی',
};

export const NETWORKS = {
  tron: { code: 'tron', label: 'TRON (TRC20)', short: 'TRC20' },
  bep20: { code: 'bep20', label: 'BNB Smart Chain (BEP20)', short: 'BEP20' },
};

/** Light format checks for wallet addresses and transaction hashes per network. */
export function isValidAddress(network, address) {
  const a = String(address || '').trim();
  if (network === 'tron') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a);
  if (network === 'bep20') return /^0x[0-9a-fA-F]{40}$/.test(a);
  return false;
}

export function isValidTxid(network, txid) {
  const t = String(txid || '').trim();
  if (network === 'tron') return /^[0-9a-fA-F]{64}$/.test(t);
  if (network === 'bep20') return /^0x[0-9a-fA-F]{64}$/.test(t);
  return false;
}
