// Deposit and withdrawal requests from the user side.

import { NETWORKS, isValidAddress, isValidTxid } from '../../core/adtypes.js';
import { esc } from '../../core/format.js';
import { InsufficientFunds } from '../../core/ledger_rules.js';
import { MoneyError, formatUsdt, parseUsdt } from '../../core/money.js';
import { PaymentError, createDeposit, createWithdraw, txidUsed, userRequests } from '../../services/payments.js';
import { getGlobals } from '../../services/settings.js';
import { balances } from '../../services/wallet.js';
import { notifyAdmins, requestText, STATUS } from '../notify.js';
import { B, T, cancelKb, confirmKb, financeKb, hint, ikb, msg, row, title } from '../ui.js';
import { showMain } from './menu.js';

const KEYS = [
  'deposit.enabled', 'withdraw.enabled', 'network.tron.enabled', 'network.bep20.enabled',
  'deposit.min.tron', 'deposit.min.bep20', 'withdraw.min.tron', 'withdraw.min.bep20',
  'withdraw.fee.tron', 'withdraw.fee.bep20', 'deposit.address.tron', 'deposit.address.bep20',
];

async function config() {
  return getGlobals(KEYS);
}

function networksFor(cfg, kind) {
  return Object.keys(NETWORKS).filter((n) => cfg[`network.${n}.enabled`] && (kind === 'withdraw' || cfg[`deposit.address.${n}`]));
}

// ---------------------------------------------------------------- deposit

async function depositStart(c) {
  const cfg = await config();
  const nets = networksFor(cfg, 'deposit');
  if (!cfg['deposit.enabled'] || !nets.length) {
    await c.reply(msg(title('💵', 'واریز وجه'), '🚧 واریز در حال حاضر غیرفعال است.', hint('لطفاً بعداً دوباره سر بزنید یا با پشتیبانی تماس بگیرید.')));
    return;
  }
  await c.clearState();
  await c.reply(
    msg(
      title('💵', 'واریز وجه (شارژ کیف پول)'),
      'شبکه واریز USDT را انتخاب کنید 👇',
      nets.map((n) => row(`🌐 ${NETWORKS[n].label}`, `حداقل ${formatUsdt(cfg[`deposit.min.${n}`])}`)).join('\n'),
    ),
    { reply_markup: ikb(nets.map((n) => [[`🌐 ${NETWORKS[n].label}`, `uD:net:${n}`]])) },
  );
}

async function depositNetwork(c, network) {
  const cfg = await config();
  if (!networksFor(cfg, 'deposit').includes(network) || !cfg['deposit.enabled']) {
    await c.toast('این شبکه فعال نیست', true);
    return;
  }
  await c.toast();
  await c.setState('deposit.amount', { network });
  const min = cfg[`deposit.min.${network}`];
  await c.show(
    msg(
      title('💵', `واریز روی ${NETWORKS[network].label}`),
      `🏦 آدرس واریز:\n<code>${esc(cfg[`deposit.address.${network}`])}</code>`,
      [
        row('🪙 ارز', 'فقط USDT'),
        row('🌐 شبکه', `<b>${NETWORKS[network].short}</b>`),
        min > 0 ? row('📉 حداقل واریز', formatUsdt(min)) : null,
      ].filter(Boolean).join('\n'),
      '⚠️ فقط USDT و فقط روی همین شبکه واریز کنید؛ واریز اشتباه قابل بازگشت نیست.',
    ),
  );
  await c.reply(msg('1️⃣ بعد از واریز، <b>مبلغ واریزی</b> را به USDT وارد کنید:', hint('مثال: 25')), { reply_markup: cancelKb('مبلغ واریزی') });
}

async function depositAmount(c) {
  let amount;
  try {
    amount = parseUsdt(c.message.text || '', { allowZero: false });
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
    await c.reply(`⚠️ ${e.message}. دوباره وارد کنید.`);
    return;
  }
  const cfg = await config();
  const min = cfg[`deposit.min.${c.data.network}`];
  if (amount < min) {
    await c.reply(`📉 حداقل واریز ${formatUsdt(min)} است. مبلغ درست را وارد کنید.`);
    return;
  }
  await c.setState('deposit.txid', { ...c.data, amount });
  const example = c.data.network === 'tron' ? 'a1b2c3… (۶۴ کاراکتر)' : '0xa1b2c3… (۶۶ کاراکتر)';
  await c.reply(msg('2️⃣ حالا <b>شناسه تراکنش (TXID / Hash)</b> را بفرستید:', hint(`از کیف پول یا صرافی خود کپی کنید. نمونه: ${example}`)), {
    reply_markup: cancelKb('TXID'),
  });
}

async function depositTxid(c) {
  const txid = String(c.message.text || '').trim();
  if (!isValidTxid(c.data.network, txid)) {
    await c.reply(c.data.network === 'tron' ? '⚠️ TXID شبکه TRON باید ۶۴ کاراکتر هگز باشد. دوباره بفرستید.' : '⚠️ TXID شبکه BEP20 باید با 0x شروع شود و ۶۶ کاراکتر باشد. دوباره بفرستید.');
    return;
  }
  if (await txidUsed(c.data.network, txid)) {
    await c.reply('⚠️ این TXID قبلاً ثبت شده است. اگر فکر می‌کنید اشتباهی رخ داده با پشتیبانی تماس بگیرید.');
    return;
  }
  await c.setState('deposit.confirm', { ...c.data, txid });
  await c.reply(
    msg(
      title('🧾', 'تایید درخواست واریز'),
      [row('🌐 شبکه', NETWORKS[c.data.network].label), row('💵 مبلغ', `<b>${formatUsdt(c.data.amount)}</b>`), row('🔗 TXID', `<code>${esc(txid)}</code>`)].join('\n'),
      '❓ اطلاعات درست است؟',
    ),
    { reply_markup: confirmKb('uD:ok', 'uD:no', '✅ ثبت درخواست') },
  );
}

async function depositConfirm(c, answer) {
  const data = await c.claimState('deposit.confirm');
  if (!data) return c.toast(T.EXPIRED, true);
  await c.toast();
  if (answer !== 'ok') {
    await c.show('❌ درخواست واریز لغو شد.');
    return showMain(c);
  }
  let req;
  try {
    req = await createDeposit(c.user, data);
  } catch (e) {
    if (e instanceof PaymentError) {
      await c.show(`⚠️ ${esc(e.message)}`);
      return showMain(c);
    }
    throw e;
  }
  await c.show(msg('✅ <b>درخواست واریز ثبت شد.</b>', requestText(req), hint('بعد از بررسی و تایید ادمین، مبلغ به کیف پول شما اضافه و به شما اطلاع داده می‌شود.')));
  await showMain(c);
  await notifyAdmins(c.io, req, c.user);
}

// ---------------------------------------------------------------- withdraw

async function withdrawStart(c) {
  const cfg = await config();
  const nets = networksFor(cfg, 'withdraw');
  if (!cfg['withdraw.enabled'] || !nets.length) {
    await c.reply(msg(title('🏧', 'برداشت وجه'), '🚧 برداشت در حال حاضر غیرفعال است.', hint('لطفاً بعداً دوباره سر بزنید.')));
    return;
  }
  const bal = await balances(c.user.id);
  await c.clearState();
  await c.reply(
    msg(
      title('🏧', 'برداشت وجه'),
      row('💰 موجودی قابل برداشت', `<b>${formatUsdt(bal.main)}</b>`),
      nets
        .map((n) => `🌐 <b>${NETWORKS[n].label}</b>\n      حداقل ${formatUsdt(cfg[`withdraw.min.${n}`])} · کارمزد ${formatUsdt(cfg[`withdraw.fee.${n}`])}`)
        .join('\n'),
      'شبکه برداشت را انتخاب کنید 👇',
    ),
    { reply_markup: ikb(nets.map((n) => [[`🌐 ${NETWORKS[n].label}`, `uW:net:${n}`]])) },
  );
}

async function withdrawNetwork(c, network) {
  const cfg = await config();
  if (!cfg['withdraw.enabled'] || !networksFor(cfg, 'withdraw').includes(network)) return c.toast('این شبکه فعال نیست', true);
  await c.toast();
  await c.setState('withdraw.address', { network });
  await c.show(msg(title('🏧', `برداشت روی ${NETWORKS[network].label}`), `شبکه ${NETWORKS[network].short} انتخاب شد.`));
  await c.reply(
    msg(
      '1️⃣ <b>آدرس کیف پول</b> مقصد را بفرستید:',
      hint(network === 'tron' ? 'آدرس TRC20 با T شروع می‌شود (۳۴ کاراکتر).' : 'آدرس BEP20 با 0x شروع می‌شود (۴۲ کاراکتر).'),
    ),
    { reply_markup: cancelKb('آدرس کیف پول') },
  );
}

async function withdrawAddress(c) {
  const address = String(c.message.text || '').trim();
  if (!isValidAddress(c.data.network, address)) {
    await c.reply('⚠️ آدرس معتبر نیست. لطفاً آدرس را دقیق کپی کنید و دوباره بفرستید.');
    return;
  }
  const [cfg, bal] = await Promise.all([config(), balances(c.user.id)]);
  const n = c.data.network;
  await c.setState('withdraw.amount', { ...c.data, address });
  await c.reply(
    msg(
      '2️⃣ <b>مبلغ برداشت</b> را به USDT وارد کنید:',
      [row('💰 موجودی', formatUsdt(bal.main)), row('📉 حداقل', formatUsdt(cfg[`withdraw.min.${n}`])), row('🧾 کارمزد', formatUsdt(cfg[`withdraw.fee.${n}`]))].join('\n'),
      hint('کارمزد از همین مبلغ کسر می‌شود.'),
    ),
    { reply_markup: cancelKb('مبلغ برداشت') },
  );
}

async function withdrawAmount(c) {
  let amount;
  try {
    amount = parseUsdt(c.message.text || '', { allowZero: false });
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
    await c.reply(`⚠️ ${e.message}. دوباره وارد کنید.`);
    return;
  }
  const [cfg, bal] = await Promise.all([config(), balances(c.user.id)]);
  const n = c.data.network;
  const min = cfg[`withdraw.min.${n}`];
  const fee = cfg[`withdraw.fee.${n}`];
  if (amount < min) return c.reply(`📉 حداقل برداشت ${formatUsdt(min)} است.`);
  if (amount <= fee) return c.reply(`⚠️ مبلغ باید بیشتر از کارمزد (${formatUsdt(fee)}) باشد.`);
  if (amount > bal.main) return c.reply(msg('😕 موجودی کافی نیست.', row('💰 موجودی شما', formatUsdt(bal.main))));
  await c.setState('withdraw.confirm', { ...c.data, amount, fee });
  await c.reply(
    msg(
      title('🧾', 'تایید درخواست برداشت'),
      [
        row('🌐 شبکه', NETWORKS[n].label),
        row('🏦 آدرس', `<code>${esc(c.data.address)}</code>`),
        row('💵 مبلغ', `<b>${formatUsdt(amount)}</b>`),
        row('🧾 کارمزد', formatUsdt(fee)),
        row('📥 دریافتی شما', `<b>${formatUsdt(amount - fee)}</b>`),
      ].join('\n'),
      '⚠️ آدرس را با دقت بررسی کنید؛ انتقال به آدرس اشتباه قابل بازگشت نیست.',
      '❓ درخواست ثبت شود؟',
    ),
    { reply_markup: confirmKb('uW:ok', 'uW:no', '✅ ثبت درخواست') },
  );
}

async function withdrawConfirm(c, answer) {
  const data = await c.claimState('withdraw.confirm');
  if (!data) return c.toast(T.EXPIRED, true);
  await c.toast();
  if (answer !== 'ok') {
    await c.show('❌ درخواست برداشت لغو شد.');
    return showMain(c);
  }
  // Re-check the live limits: settings may have changed while the form was open.
  const cfg = await config();
  const n = data.network;
  if (!cfg['withdraw.enabled'] || !cfg[`network.${n}.enabled`]) {
    await c.show('🚧 برداشت روی این شبکه همین حالا غیرفعال شد. درخواست ثبت نشد.');
    return showMain(c);
  }
  const fee = cfg[`withdraw.fee.${n}`];
  if (data.amount < cfg[`withdraw.min.${n}`] || data.amount <= fee) {
    await c.show('⚠️ حداقل مبلغ یا کارمزد تغییر کرده است. لطفاً دوباره درخواست دهید.');
    return showMain(c);
  }
  let req;
  try {
    req = await createWithdraw(c.user, { network: n, amount: data.amount, fee, address: data.address });
  } catch (e) {
    if (e instanceof InsufficientFunds) {
      await c.show('❌ موجودی کافی نیست. درخواست ثبت نشد.');
      return showMain(c);
    }
    if (e instanceof PaymentError) {
      await c.show(`⚠️ ${esc(e.message)}`);
      return showMain(c);
    }
    throw e;
  }
  await c.show(msg('✅ <b>درخواست برداشت ثبت شد.</b>', requestText(req), hint('مبلغ تا زمان بررسی رزرو می‌شود. نتیجه به شما اطلاع داده می‌شود.')));
  await showMain(c);
  await notifyAdmins(c.io, req, c.user);
}

// ---------------------------------------------------------------- my requests

async function myRequests(c) {
  const rows = await userRequests(c.user.id, 8);
  const lines = rows.map(
    (r) => `${r.kind === 'deposit' ? '💵 واریز' : '🏧 برداشت'} <code>#${r.id}</code> · <b>${formatUsdt(r.amount)}</b>\n      ${STATUS[r.status] || r.status}`,
  );
  await c.reply(msg(title('🧾', 'درخواست‌های من'), lines.length ? lines.join('\n\n') : '📭 هنوز درخواستی ثبت نکرده‌اید.', hint('۸ درخواست آخر نمایش داده می‌شود.')), {
    reply_markup: financeKb(),
  });
}

export function register(r) {
  r.button(B.DEPOSIT, depositStart);
  r.button(B.WITHDRAW, withdrawStart);
  r.button(B.MY_REQUESTS, myRequests);
  r.callback('uD', (c, [a, b]) => (a === 'net' ? depositNetwork(c, b) : depositConfirm(c, a)));
  r.callback('uW', (c, [a, b]) => (a === 'net' ? withdrawNetwork(c, b) : withdrawConfirm(c, a)));
  r.state('deposit.amount', depositAmount);
  r.state('deposit.txid', depositTxid);
  r.state('withdraw.address', withdrawAddress);
  r.state('withdraw.amount', withdrawAmount);
  const press = (c) => c.reply('👆 لطفاً با دکمه‌های پیام بالا پاسخ دهید.');
  r.state('deposit.confirm', press);
  r.state('withdraw.confirm', press);
}
