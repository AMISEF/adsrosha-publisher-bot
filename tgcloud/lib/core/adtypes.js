// Ad types supported by the platform. Pure: no SDK imports.

export const AD_TYPES = {
  member: { code: 'member', label: 'ممبری', emoji: '👥', unit: 'هر عضو' },
  view: { code: 'view', label: 'ویویی', emoji: '👁', unit: 'هر ۱۰۰۰ بازدید' },
  bot_start: { code: 'bot_start', label: 'رباتی', emoji: '🤖', unit: 'هر استارت' },
  timed_post: { code: 'timed_post', label: 'پست زمان‌دار', emoji: '⏱', unit: 'هر پست' },
  tg_ads: { code: 'tg_ads', label: 'تلگرام ادز', emoji: '📣', unit: 'هر سفارش' },
  proxy: { code: 'proxy', label: 'پروکسی', emoji: '🛡', unit: 'هر روز' },
};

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
