// Pure double-entry rules. Every money movement is a set of legs that sum to zero.
// Balances are never edited directly; an account's balance is the sum of its ledger entries.

export const USER_MAIN = 'main'; // available balance
export const USER_PENDING = 'pending'; // earned but held (hold period)
export const USER_LOCKED = 'locked'; // reserved: running campaigns and withdrawals awaiting review
export const USER_ACCOUNT_KINDS = [USER_MAIN, USER_PENDING, USER_LOCKED];

// System accounts: code → [description, allowNegative]
export const SYSTEM_ACCOUNTS = {
  'platform:revenue': ['درآمد پلتفرم', false],
  'platform:adjustments': ['اصلاحات دستی ادمین', true],
  'external:tron': ['ورود و خروج پول روی TRON', true],
  'external:bep20': ['ورود و خروج پول روی BEP20', true],
  'network:payouts': ['پرداخت به نمایش‌دهنده‌ها از محل فروش', true],
  'platform:penalties': ['جریمه‌های لفت', false],
};

export class LedgerError extends Error {}

export class InsufficientFunds extends LedgerError {
  constructor() {
    super('موجودی کافی نیست');
  }
}

/** A leg: { accountId, amount } — amount in micro-USDT, positive = credit, negative = debit. */
export function validateLegs(legs) {
  if (!Array.isArray(legs) || legs.length < 2) throw new LedgerError('هر تراکنش حداقل دو طرف دارد');
  const seen = new Set();
  let sum = 0;
  for (const leg of legs) {
    if (!Number.isSafeInteger(leg.amount)) throw new LedgerError('مبلغ باید عدد صحیح باشد');
    if (leg.amount === 0) throw new LedgerError('طرف صفر مجاز نیست');
    if (!Number.isSafeInteger(leg.accountId)) throw new LedgerError('حساب نامعتبر است');
    if (seen.has(leg.accountId)) throw new LedgerError('یک حساب دو بار در یک تراکنش آمده');
    seen.add(leg.accountId);
    sum += leg.amount;
  }
  if (sum !== 0) throw new LedgerError('جمع تراکنش صفر نیست');
}

export function transferLegs(fromAccount, toAccount, amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new LedgerError('مبلغ انتقال باید مثبت باشد');
  if (fromAccount === toAccount) throw new LedgerError('مبدا و مقصد یکی است');
  return [
    { accountId: fromAccount, amount: -amount },
    { accountId: toAccount, amount },
  ];
}

/** Reference implementation used by tests: { id: [balance, allowNegative] } → new balances or throw. */
export function applyLegs(balances, legs) {
  validateLegs(legs);
  const result = {};
  for (const leg of legs) {
    if (!(leg.accountId in balances)) throw new LedgerError(`حساب ${leg.accountId} پیدا نشد`);
    const [balance, allowNegative] = balances[leg.accountId];
    const next = balance + leg.amount;
    if (next < 0 && !allowNegative) throw new InsufficientFunds();
    result[leg.accountId] = next;
  }
  return result;
}
