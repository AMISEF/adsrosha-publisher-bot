// Messages about payment requests, shared by the user and admin screens.

import { NETWORKS } from '../core/adtypes.js';
import { atUsername, esc, faDateTime, fullName } from '../core/format.js';
import { formatUsdt } from '../core/money.js';
import { adminIds } from '../services/admins.js';
import { ikb, msg, row, title } from './ui.js';

export const STATUS = {
  pending: '⏳ در انتظار بررسی',
  approved: '✅ تایید شده',
  rejected: '❌ رد شده',
};

export function requestText(req, user = null, { forAdmin = false } = {}) {
  const isDep = req.kind === 'deposit';
  const net = NETWORKS[req.network]?.label || req.network;
  const lines = [
    row('🔢 شماره', `<code>#${req.id}</code>`, ''),
    row('🌐 شبکه', esc(net), ''),
    row('💵 مبلغ', `<b>${formatUsdt(req.amount)}</b>`, ''),
  ];
  if (!isDep) {
    lines.push(row('🧾 کارمزد', formatUsdt(req.fee), ''));
    lines.push(row('📥 مبلغ دریافتی', `<b>${formatUsdt(Number(req.amount) - Number(req.fee))}</b>`, ''));
    lines.push(row('🏦 آدرس مقصد', `<code>${esc(req.address)}</code>`, ''));
    if (req.txid) lines.push(row('🔗 کد تراکنش', `<code>${esc(req.txid)}</code>`, ''));
  } else {
    lines.push(row('🔗 TXID', `<code>${esc(req.txid)}</code>`, ''));
  }
  lines.push(row('📅 زمان ثبت', faDateTime(req.created_at), ''));
  lines.push(row('📌 وضعیت', STATUS[req.status] || req.status, ''));
  if (req.note) lines.push(row('📝 توضیح', esc(req.note), ''));
  const blocks = [title(isDep ? '💵' : '🏧', isDep ? 'درخواست واریز' : 'درخواست برداشت'), lines.join('\n')];
  if (forAdmin && user) {
    blocks.push(
      [
        '<b>👤 کاربر</b>',
        row('📝 نام', esc(fullName(user)), ''),
        row('🔗 یوزرنیم', esc(atUsername(user.username)), ''),
        row('🆔 آیدی', `<code>${user.tg_id}</code>`, ''),
      ].join('\n'),
    );
  }
  return msg(...blocks);
}

export function adminRequestKb(req) {
  if (req.status !== 'pending') return ikb([[['👤 پرونده کاربر', `Au:${req.tg_id}`]]]);
  return ikb([
    [
      ['✅ تایید', `Apa:${req.id}`],
      ['❌ رد', `Apr:${req.id}`],
    ],
    [['👤 پرونده کاربر', `Au:${req.tg_id}`]],
  ]);
}

/** A short notice to every admin (a new item in a review queue). Failures are ignored. */
export async function notifyAdminsText(io, text, markup = null) {
  for (const id of await adminIds()) await io.trySend(id, text, markup ? { reply_markup: markup } : {});
}

/** Tell every admin about a new request, with approve/reject buttons. */
export async function notifyAdmins(io, req, user) {
  const head = req.kind === 'deposit' ? '🔔 درخواست واریز جدید' : '🔔 درخواست برداشت جدید';
  const text = msg(`<b>${head}</b>`, requestText(req, user, { forAdmin: true }));
  for (const id of await adminIds()) await io.trySend(id, text, { reply_markup: adminRequestKb(req) });
}
