// Platform end-to-end scenario. NOT deployed: copied to tgcloud/endpoints/zz_e2e.js only while
// running `npx tgcloud run endpoints/zz_e2e '{}' --ctx '{ initData: { user: { id: 1 } } }'`,
// then removed. Runs the real handlers in test mode (no messages are sent), checks each step,
// and deletes every row it created.

import { handleMessage, handleCallback } from '../lib/bot/app.js';
import { all, get, inList, run } from '../lib/services/db.js';
import { KEY_INDEX } from '../lib/core/settings_registry.js';

const OWNER = { id: 814256165, first_name: 'AMISEF', username: 'Alferd_NobeL' };
const A = { id: 990000001, first_name: 'تست', last_name: 'یک', username: 'e2e_user_one' };
const S = { id: 990000002, first_name: 'Test', last_name: 'Two', username: 'e2e_user_two' };
const R = { id: 990000003, first_name: 'Admin', last_name: 'Three', username: 'e2e_admin_three' };
const TEST_IDS = [A.id, S.id, R.id];

export default async function () {
  const results = [];
  let mid = 1;
  const ok = (name, cond, detail = '') => results.push({ step: name, pass: Boolean(cond), ...(cond ? {} : { detail: String(detail).slice(0, 400) }) });
  const send = (from, text, extra = {}) =>
    handleMessage({ message_id: ++mid, date: 0, from, chat: { id: from.id, type: 'private' }, ...(text != null ? { text } : {}), ...extra }, { test: true });
  const press = (from, data) =>
    handleCallback({ id: `e2e${++mid}`, from, data, message: { message_id: 1, chat: { id: from.id, type: 'private' }, date: 0 } }, { test: true });
  const txt = (calls) => (calls || []).map((c) => c.text || c.caption || '').join(' | ');
  const toast = (calls) => (calls || []).filter((c) => c.method === 'answerCallbackQuery').map((c) => c.text).join(' | ');
  const bal = async (tg) => {
    const r = await get(
      `SELECT COALESCE(SUM(e.amount),0) AS b FROM users u JOIN accounts a ON a.owner_user_id = u.id AND a.kind = :k
       LEFT JOIN ledger_entries e ON e.account_id = a.id WHERE u.tg_id = :t`,
      { t: tg, k: 'main' },
    );
    return Number(r?.b || 0);
  };
  const startedAt = Math.floor(Date.now() / 1000) - 1; // only audit rows written by this run are removed
  const ownerExisted = Boolean(await get('SELECT 1 AS x FROM users WHERE tg_id = :t', { t: OWNER.id }));
  const addrKey = 'deposit.address.tron';
  const prevAddr = await get(`SELECT value FROM setting_values WHERE scope='global' AND scope_id='' AND "key" = :k`, { k: addrKey });

  try {
    // 1. registration
    let c = await send(A, '/start');
    ok('1 start new user (banner)', /خوش آمدید/.test(txt(c)) && c[0]?.method === 'sendPhoto', txt(c));
    const u = await get('SELECT tg_id, first_name, last_name, username FROM users WHERE tg_id = :t', { t: A.id });
    ok('1 stores id + name + username', u && u.first_name === 'تست' && u.last_name === 'یک' && u.username === 'e2e_user_one', JSON.stringify(u));
    c = await send(S, `/start ref_${A.id}`);
    ok('1 referral link', /لینک دعوت/.test(txt(c)), txt(c));
    c = await send(OWNER, '/start');
    ok('1 owner sees admin button', JSON.stringify(c).includes('پنل مدیریت'), '');

    // 2. menus
    for (const b of ['👤 پروفایل', '💳 امور مالی', '💰 موجودی', '🧾 تراکنش‌ها', '📈 نرخ‌ها', '🎁 دعوت دوستان', '📘 راهنما', '💬 پشتیبانی', '🔥 تبلیغ‌های فعال', '📊 آمار من', '📡 رسانه‌های من', '🏆 برترین‌های هفته', '🛠 اتصال ربات (API)', '📋 درخواست‌های من']) {
      c = await send(A, b);
      ok(`2 menu ${b}`, c.length > 0 && !/خطای موقت/.test(txt(c)), txt(c));
    }
    c = await send(A, '🎁 دعوت دوستان');
    ok('2 referral count = 1', /دعوت‌شده‌ها: ۱/.test(txt(c)) && txt(c).includes(`ref_${A.id}`), txt(c));

    // 3. access control
    c = await press(A, 'Ah');
    ok('3 non-admin refused', /فقط برای ادمین/.test(toast(c)), toast(c));
    c = await send(OWNER, '/admin');
    ok('3 owner opens panel', /پنل مدیریت/.test(txt(c)), txt(c));
    c = await press(OWNER, 'Ast');
    ok('3 stats', /آمار ربات/.test(txt(c)), txt(c));

    // 4. admin credits user A via the adjust flow
    await press(OWNER, 'Aadj');
    await send(OWNER, String(A.id));
    await send(OWNER, '25');
    c = await send(OWNER, 'e2e test credit');
    ok('4 adjust confirm shown', /تایید اصلاح موجودی/.test(txt(c)), txt(c));
    c = await press(OWNER, 'Auc:ok');
    ok('4 adjust done + user notified', /انجام شد/.test(txt(c)) && c.some((x) => x.chat_id === A.id), txt(c));
    ok('4 balance 25', (await bal(A.id)) === 25_000_000, await bal(A.id));

    // 5. transfer A → S by username, double confirm
    await send(A, '💸 انتقال');
    c = await send(A, '@e2e_user_two');
    ok('5 recipient found', /Test Two/.test(txt(c)), txt(c));
    c = await send(A, '۷٫۵');
    ok('5 confirm', /تایید انتقال/.test(txt(c)), txt(c));
    c = await press(A, 'uT:ok');
    ok('5 transfer done + recipient notified', /انتقال انجام شد/.test(txt(c)) && c.some((x) => x.chat_id === S.id), txt(c));
    c = await press(A, 'uT:ok');
    ok('5 second tap does nothing', /منقضی/.test(toast(c)), toast(c));
    ok('5 balances', (await bal(A.id)) === 17_500_000 && (await bal(S.id)) === 7_500_000, `${await bal(A.id)} / ${await bal(S.id)}`);
    await send(A, '💸 انتقال');
    await send(A, '@e2e_user_two');
    c = await send(A, '1000');
    ok('5 overdraw refused', /موجودی کافی نیست/.test(txt(c)), txt(c));
    await send(A, '✖️ انصراف');

    // 6. removed features: Charity and Check are gone everywhere
    c = await send(A, '💳 امور مالی');
    ok('6 finance menu has no charity/check', !/خیریه|📝 چک/.test(JSON.stringify(c)), JSON.stringify(c));
    for (const gone of ['🕌 خیریه', '📝 چک']) {
      c = await send(A, gone);
      ok(`6 ${gone} not handled`, /منو به‌روز شد/.test(txt(c)), txt(c));
    }
    c = await press(A, 'uC:ok');
    ok('6 old charity button dead', /منقضی/.test(toast(c)), toast(c));
    c = await send(A, '/help');
    ok('6 help has no charity', !/خیریه/.test(txt(c)), txt(c));

    // 7. withdraw: hold → approve
    c = await send(A, '🏧 برداشت');
    ok('7 withdraw networks', JSON.stringify(c).includes('uW:net:tron'), txt(c));
    await press(A, 'uW:net:tron');
    c = await send(A, 'bad');
    ok('7 bad address refused', /معتبر نیست/.test(txt(c)), txt(c));
    await send(A, 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
    await send(A, '10.5');
    c = await press(A, 'uW:ok');
    ok('7 withdraw request + admin notified', /درخواست برداشت ثبت شد/.test(txt(c)) && c.some((x) => x.chat_id === OWNER.id), txt(c));
    ok('7 funds held', (await bal(A.id)) === 7_000_000, await bal(A.id));
    const wd = await get(`SELECT id FROM payment_requests WHERE tg_id = :t AND kind = 'withdraw' ORDER BY id DESC`, { t: A.id });
    c = await press(OWNER, `Apa:${wd.id}`);
    ok('7 approve asks for the tx hash', /کد تراکنش/.test(txt(c)), txt(c));
    c = await send(OWNER, 'e'.repeat(64));
    ok('7 approve + user told', c.some((x) => x.chat_id === A.id && /برداشت شما انجام شد/.test(x.text || '')), txt(c));
    c = await press(OWNER, `Apa:${wd.id}`);
    ok('7 approve twice refused', /قبلاً بررسی شده/.test(toast(c)), toast(c));

    // 8. deposit: reject then approve
    await run(
      `INSERT INTO setting_values (scope, scope_id, "key", value, updated_by) VALUES ('global', '', :k, :v, :by)
       ON CONFLICT (scope, scope_id, "key") DO UPDATE SET value = excluded.value`,
      { k: addrKey, v: JSON.stringify('TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'), by: OWNER.id },
    );
    await send(S, '💵 واریز وجه');
    c = await press(S, 'uD:net:tron');
    ok('8 deposit address shown', /TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE/.test(txt(c)), txt(c));
    await send(S, '12');
    await send(S, 'a'.repeat(64));
    c = await press(S, 'uD:ok');
    ok('8 deposit request', /درخواست واریز ثبت شد/.test(txt(c)), txt(c));
    let dep = await get(`SELECT id FROM payment_requests WHERE tg_id = :t AND kind = 'deposit' ORDER BY id DESC`, { t: S.id });
    await press(OWNER, `Apr:${dep.id}`);
    c = await send(OWNER, 'e2e: not found on chain');
    ok('8 reject + user told reason', c.some((x) => x.chat_id === S.id && /not found on chain/.test(x.text || '')), txt(c));
    await send(S, '💵 واریز وجه');
    await press(S, 'uD:net:tron');
    await send(S, '12');
    await send(S, 'b'.repeat(64));
    await press(S, 'uD:ok');
    dep = await get(`SELECT id FROM payment_requests WHERE tg_id = :t AND kind = 'deposit' ORDER BY id DESC`, { t: S.id });
    c = await press(OWNER, `Apa:${dep.id}`);
    ok('8 approve credits', (await bal(S.id)) === 19_500_000, await bal(S.id));

    // 9. admin management (owner only)
    await send(R, '/start');
    await press(OWNER, 'Ada');
    c = await send(OWNER, String(R.id));
    ok('9 add admin confirm shows name/username', /Admin Three/.test(txt(c)) && /e2e_admin_three/.test(txt(c)), txt(c));
    c = await press(OWNER, 'Adc:ok');
    ok('9 admin added', /اضافه شد/.test(txt(c)), txt(c));
    c = await press(OWNER, 'Ad');
    ok('9 admin list: name, id, username', ['AMISEF', '814256165', 'Admin Three', '990000003', '@e2e_admin_three'].every((s) => txt(c).includes(s)), txt(c));
    c = await press(R, 'Ast');
    ok('9 new admin can use panel', /آمار ربات/.test(txt(c)), txt(c));
    c = await press(R, 'Ad');
    ok('9 new admin cannot manage admins', /فقط برای مالک/.test(toast(c)), toast(c));
    await press(OWNER, `Adr:${R.id}`);
    c = await press(OWNER, `Adx:${R.id}`);
    ok('9 admin removed', !(await get('SELECT 1 AS x FROM admins WHERE tg_id = :t', { t: R.id })), txt(c));

    // 9b. phase 1: media registration and review
    await press(A, 'mdA:bot');
    await send(A, '@e2e_test_bot');
    await send(A, '1000');
    c = await press(A, 'mdC:0');
    ok('9b media registered + admins told', /ثبت شد/.test(txt(c)) && c.some((x) => x.chat_id === OWNER.id), txt(c));
    const md = await get(`SELECT id FROM media WHERE username = 'e2e_test_bot'`);
    c = await press(OWNER, 'Amq');
    ok('9b review queue', /بررسی رسانه/.test(txt(c)), txt(c));
    c = await press(OWNER, `Ama:${md.id}`);
    ok('9b approve + owner told', c.some((x) => x.chat_id === A.id && /تایید شد/.test(x.text || '')), txt(c));
    c = await send(A, '🛠 اتصال ربات (API)');
    ok('9b toolbox shows the key', /کلیدهای شما/.test(txt(c)), txt(c));
    c = await press(OWNER, 'Aacq');
    ok('9b acquisition report', /گزارش جذب/.test(txt(c)), txt(c));
    c = await press(OWNER, 'Acp');
    ok('9b campaigns list', /کمپین‌ها/.test(txt(c)), txt(c));

    // 10. ban / unban
    await press(OWNER, `Aub:${S.id}`);
    c = await send(S, '👤 پروفایل');
    ok('10 banned user blocked', /مسدود/.test(txt(c)), txt(c));
    await press(OWNER, `Aub:${S.id}`);
    c = await send(S, '👤 پروفایل');
    ok('10 unbanned', /پروفایل/.test(txt(c)), txt(c));

    // 11. settings edit through the panel (a harmless key, restored below)
    const idx = KEY_INDEX['transfer.min'];
    await press(OWNER, `Ae:global:-:${idx}`);
    c = await send(OWNER, 'abc');
    ok('11 invalid setting refused', /❌/.test(txt(c)), txt(c));
    c = await send(OWNER, '0.1');
    ok('11 setting saved', /ذخیره شد/.test(txt(c)) && /0.10 USDT/.test(txt(c)), txt(c));
    await press(OWNER, `Ax:global:-:${idx}`);

    // 12. history and ledger integrity: every posted tx sums to zero
    c = await send(A, '🧾 تراکنش‌ها');
    ok('12 history lists tx', /انتقال وجه/.test(txt(c)) && !/خیریه/.test(txt(c)), txt(c));
    const bad = await all(`SELECT tx_id, SUM(amount) AS s FROM ledger_entries GROUP BY tx_id HAVING s != 0`);
    ok('12 ledger balanced', bad.length === 0, JSON.stringify(bad));
    c = await send(A, 'random text');
    ok('12 unknown text handled', /منو به‌روز شد/.test(txt(c)), txt(c));
  } catch (e) {
    ok('scenario crashed', false, e && (e.stack || e.message));
  } finally {
    await cleanup(ownerExisted, prevAddr, addrKey, startedAt);
  }

  const failed = results.filter((r) => !r.pass);
  const leftovers = await get(
    `SELECT (SELECT count(*) FROM users WHERE tg_id IN (990000001,990000002,990000003)) AS users,
            (SELECT count(*) FROM ledger_entries) AS entries,
            (SELECT count(*) FROM payment_requests) AS requests,
            (SELECT count(*) FROM admins) AS admins`,
  );
  return { total: results.length, passed: results.length - failed.length, failed, leftovers };
}

async function cleanup(ownerExisted, prevAddr, addrKey, startedAt) {
  const tg = inList(TEST_IDS, 't');
  const userRows = await all(`SELECT id FROM users WHERE tg_id IN (${tg.sql})`, tg.params);
  const ownerRow = ownerExisted ? null : await get('SELECT id FROM users WHERE tg_id = :t', { t: OWNER.id });
  const userIds = [...userRows.map((r) => r.id), ...(ownerRow ? [ownerRow.id] : [])];
  if (userIds.length) {
    const u = inList(userIds, 'u');
    const accs = await all(`SELECT id FROM accounts WHERE owner_user_id IN (${u.sql})`, u.params);
    if (accs.length) {
      const a = inList(accs.map((r) => r.id), 'a');
      const txs = await all(`SELECT DISTINCT tx_id FROM ledger_entries WHERE account_id IN (${a.sql})`, a.params);
      if (txs.length) {
        const t = inList(txs.map((r) => r.tx_id), 'x');
        await run(`DELETE FROM ledger_entries WHERE tx_id IN (${t.sql})`, t.params);
        await run(`DELETE FROM ledger_txs WHERE id IN (${t.sql})`, t.params);
      }
      await run(`DELETE FROM accounts WHERE id IN (${a.sql})`, a.params);
    }
    await run(`DELETE FROM payment_requests WHERE user_id IN (${u.sql})`, u.params);
    await run(`DELETE FROM media WHERE owner_user_id IN (${u.sql})`, u.params);
    await run(`DELETE FROM users WHERE id IN (${u.sql})`, u.params);
  }
  // failed txs created by test users that never got entries
  await run(`DELETE FROM ledger_txs WHERE idempotency_key LIKE 'transfer:99000000%' OR idempotency_key LIKE 'adjust:814256165:%'`);
  const all3 = inList([...TEST_IDS, OWNER.id], 's');
  await run(`DELETE FROM sessions WHERE tg_id IN (${all3.sql})`, all3.params);
  await run(`DELETE FROM admins WHERE tg_id IN (${tg.sql})`, tg.params);
  await run(`DELETE FROM audit_log WHERE actor_tg_id = 814256165 AND created_at >= :since`, { since: startedAt });
  if (prevAddr) {
    await run(`UPDATE setting_values SET value = :v WHERE scope='global' AND scope_id='' AND "key" = :k`, { v: prevAddr.value, k: addrKey });
  } else {
    await run(`DELETE FROM setting_values WHERE scope='global' AND scope_id='' AND "key" = :k`, { k: addrKey });
  }
  await run(`DELETE FROM setting_values WHERE scope='global' AND "key" = 'transfer.min' AND updated_by = 814256165`);
}
