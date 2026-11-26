// Owner only: list, add and remove admins. Each admin shows name, user id and username.

import { atUsername, esc, faDate, fullName } from '../../core/format.js';
import { addAdmin, getAdmin, isAdmin, listAdmins, removeAdmin } from '../../services/admins.js';
import { findUser, getByTgId } from '../../services/users.js';
import { clearAdminCommands, setAdminCommands } from '../commands.js';
import { confirmKb, hint, ikb, mainKb, msg, pickUserKb, row, title } from '../ui.js';
import { backHome } from './panel.js';

async function listView() {
  const admins = await listAdmins();
  const blocks = admins.map((a, i) =>
    [
      `${a.is_owner ? '👑' : '🛡'} <b>${i + 1}. ${esc(fullName(a))}</b>${a.is_owner ? ' (مالک)' : ''}`,
      row('🆔 آیدی', `<code>${a.tg_id}</code>`, '   '),
      row('🔗 یوزرنیم', esc(atUsername(a.username)), '   '),
      a.is_owner ? null : row('📅 افزوده شده', faDate(a.created_at), '   '),
    ]
      .filter(Boolean)
      .join('\n'),
  );
  const rows = admins.filter((a) => !a.is_owner).map((a) => [[`❌ حذف ${fullName(a).slice(0, 30)}`, `Adr:${a.tg_id}`]]);
  rows.unshift([['➕ افزودن ادمین جدید', 'Ada']]);
  rows.push([backHome]);
  return {
    text: msg(title('👮', 'مدیریت ادمین‌ها'), blocks.join('\n\n'), hint(`تعداد: ${admins.length} نفر. فقط مالک می‌تواند ادمین اضافه یا حذف کند.`)),
    extra: { reply_markup: ikb(rows) },
  };
}

async function list(c) {
  await c.clearState();
  await c.toast();
  const v = await listView();
  await c.show(v.text, v.extra);
}

async function addPrompt(c) {
  await c.setState('admin.addadmin', {});
  await c.toast();
  await c.reply(
    msg(
      title('➕', 'افزودن ادمین'),
      'یکی از این روش‌ها:',
      ['• دکمه «👤 انتخاب کاربر از مخاطبین» را بزنید', '• آیدی عددی کاربر را بفرستید', '• یوزرنیم کاربر را بفرستید (مثل @username)'].join('\n'),
      hint('با آیدی عددی، حتی کسی که هنوز ربات را استارت نکرده هم اضافه می‌شود.'),
    ),
    { reply_markup: pickUserKb(4, 'آیدی عددی یا @یوزرنیم') },
  );
}

async function addFromMessage(c) {
  const m = c.message;
  let info = null;
  if (m.users_shared?.users?.length) {
    const s = m.users_shared.users[0];
    const known = await getByTgId(s.user_id);
    info = { tg_id: s.user_id, first_name: s.first_name || known?.first_name || '', last_name: s.last_name || known?.last_name || '', username: s.username || known?.username || null };
  } else if (m.text) {
    const text = m.text.trim();
    const known = await findUser(text);
    if (known) info = { tg_id: known.tg_id, first_name: known.first_name, last_name: known.last_name, username: known.username };
    else if (/^\d{5,15}$/.test(text.replace(/[\s,]/g, ''))) {
      const id = Number(text.replace(/[\s,]/g, ''));
      // Not a bot user yet: try Telegram for a name (works only if they have talked to the bot).
      let chat = null;
      try {
        chat = await c.io.call('getChat', { chat_id: id });
      } catch {
        chat = null;
      }
      info = { tg_id: id, first_name: chat?.first_name || '', last_name: chat?.last_name || '', username: chat?.username || null };
    }
  }
  if (!info) return c.reply('🔍 کاربر پیدا نشد. یوزرنیم فقط برای کسانی کار می‌کند که ربات را استارت کرده‌اند؛ آیدی عددی را امتحان کنید.');
  if (await isAdmin(info.tg_id)) return c.reply('ℹ️ این کاربر از قبل ادمین است. کاربر دیگری بفرستید یا «✖️ انصراف» را بزنید.');
  await c.setState('admin.addadmin.confirm', info);
  await c.reply(
    msg(
      title('🧾', 'تایید افزودن ادمین'),
      [row('📝 نام', `<b>${esc(fullName(info))}</b>`), row('🆔 آیدی', `<code>${info.tg_id}</code>`), row('🔗 یوزرنیم', esc(atUsername(info.username)))].join('\n'),
      '⚠️ ادمین به تنظیمات، موجودی کاربران و درخواست‌های مالی دسترسی کامل دارد.',
      '❓ اضافه شود؟',
    ),
    { reply_markup: confirmKb('Adc:ok', 'Adc:no', '✅ افزودن') },
  );
}

async function addConfirm(c, [answer]) {
  const info = await c.claimState('admin.addadmin.confirm');
  if (!info) return c.toast('⌛️ منقضی شده', true);
  await c.toast();
  await c.reply('👑', { reply_markup: mainKb(true) });
  if (answer !== 'ok') return c.show('❌ افزودن ادمین لغو شد.');
  const added = await addAdmin(info.tg_id, info, c.from.id);
  const v = await listView();
  await c.show(msg(added ? `✅ <b>${esc(fullName(info))}</b> به ادمین‌ها اضافه شد.` : 'ℹ️ این کاربر از قبل ادمین بود.', v.text), v.extra);
  if (added) {
    await setAdminCommands(c.io, info.tg_id);
    await c.io.trySend(info.tg_id, msg(title('👑', 'شما ادمین شدید'), 'برای ورود به پنل مدیریت /admin را بزنید.'), { reply_markup: mainKb(true) });
  }
}

async function removeAsk(c, [tgId]) {
  const a = await getAdmin(Number(tgId));
  if (!a || a.is_owner) return c.toast('این ادمین پیدا نشد', true);
  await c.toast();
  await c.show(msg(title('❌', 'حذف ادمین'), `آیا <b>${esc(fullName(a))}</b> (<code>${a.tg_id}</code>) از ادمین‌ها حذف شود؟`), {
    reply_markup: confirmKb(`Adx:${a.tg_id}`, 'Ad', '🗑 بله، حذف شود', '🔙 خیر'),
  });
}

async function removeDo(c, [tgId]) {
  const a = await getAdmin(Number(tgId));
  const removed = await removeAdmin(Number(tgId), c.from.id);
  await c.toast(removed ? '🗑 حذف شد' : 'قبلاً حذف شده بود');
  const v = await listView();
  await c.show(v.text, v.extra);
  if (removed) await clearAdminCommands(c.io, Number(tgId));
  if (removed && a) await c.io.trySend(a.tg_id, '🔕 دسترسی ادمین شما برداشته شد.', { reply_markup: mainKb(false) });
}

export function register(r) {
  const owner = { owner: true };
  r.callback('Ad', list, owner);
  r.callback('Ada', addPrompt, owner);
  r.callback('Adc', addConfirm, owner);
  r.callback('Adr', removeAsk, owner);
  r.callback('Adx', removeDo, owner);
  r.state('admin.addadmin', addFromMessage, owner);
  r.state('admin.addadmin.confirm', (c) => c.reply('👆 لطفاً با دکمه‌های پیام بالا پاسخ دهید.'), owner);
}
