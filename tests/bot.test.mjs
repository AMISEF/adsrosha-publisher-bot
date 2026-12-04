// End-to-end flows through the real handlers, with the mocked SDK recording Bot API calls.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import * as mockDb from './sdk-mock/db.mjs';
import { api } from './sdk-mock/sdk.mjs';
import * as schema from '../tgcloud/schema.js';
import handleMessageDefault from '../tgcloud/handlers/message.js';
import handleCallbackDefault from '../tgcloud/handlers/callback_query.js';
import { B } from '../tgcloud/lib/bot/ui.js';
import { KEY_INDEX } from '../tgcloud/lib/core/settings_registry.js';
import * as wallet from '../tgcloud/lib/services/wallet.js';
import * as users from '../tgcloud/lib/services/users.js';
import * as admins from '../tgcloud/lib/services/admins.js';
import * as payments from '../tgcloud/lib/services/payments.js';

const OWNER = { id: 814256165, first_name: 'AMISEF', username: 'Alferd_NobeL' };
const ALI = { id: 900000001, first_name: 'Ali', last_name: 'Test', username: 'ali_test' };
const SARA = { id: 900000002, first_name: 'Sara', username: 'sara_test' };
const REZA = { id: 900000003, first_name: 'Reza' };

let updateId = 1;
let msgId = 1;

// ---------------------------------------------------------------- output checks

function checkHtml(text) {
  const stack = [];
  for (const m of String(text).matchAll(/<(\/?)([a-z]+)[^>]*>/g)) {
    const [, close, tag] = m;
    assert.ok(['b', 'i', 'code', 'a', 'u', 's', 'pre', 'blockquote'].includes(tag), `unsupported tag <${tag}> in: ${text}`);
    if (close) assert.equal(stack.pop(), tag, `unbalanced </${tag}> in: ${text}`);
    else stack.push(tag);
  }
  assert.equal(stack.length, 0, `unclosed tags ${stack} in: ${text}`);
  assert.ok(!/&(?!amp;|lt;|gt;|quot;)/.test(String(text).replace(/<[^>]+>/g, '')), `raw & in: ${text}`);
}

function checkCall(call) {
  const p = call.params;
  if (p.text !== undefined && call.method !== 'answerCallbackQuery') {
    assert.ok(String(p.text).length > 0, `${call.method} with empty text`);
    assert.ok(String(p.text).length <= 4096, `${call.method} text too long (${p.text.length})`);
    if (p.parse_mode === 'HTML') checkHtml(p.text);
  }
  if (p.caption !== undefined) {
    assert.ok(String(p.caption).length <= 1024, `${call.method} caption too long (${p.caption.length})`);
    if (p.parse_mode === 'HTML') checkHtml(p.caption);
  }
  for (const r of p.reply_markup?.inline_keyboard || []) {
    for (const b of r) {
      assert.ok(b.text && b.text.length <= 64, `button text: ${b.text}`);
      if (b.callback_data !== undefined) {
        assert.ok(Buffer.byteLength(b.callback_data) <= 64, `callback_data too long: ${b.callback_data}`);
        assert.ok(b.callback_data.length > 0);
      }
    }
  }
}

function since(mark) {
  const calls = api.__calls.slice(mark);
  calls.forEach(checkCall);
  return calls;
}

// ---------------------------------------------------------------- drivers

async function send(from, text, extra = {}) {
  const mark = api.__calls.length;
  const message = { message_id: ++msgId, date: 0, from, chat: { id: from.id, type: 'private' }, ...(text !== null ? { text } : {}), ...extra };
  await handleMessageDefault(message, { update: { update_id: ++updateId, message } });
  return since(mark);
}

async function press(from, data, messageId = 777) {
  const mark = api.__calls.length;
  const cb = { id: `cb${++updateId}`, from, data, message: { message_id: messageId, chat: { id: from.id, type: 'private' }, date: 0 } };
  await handleCallbackDefault(cb, { update: { update_id: updateId, callback_query: cb } });
  return since(mark);
}

const texts = (calls) => calls.filter((c) => c.params.text || c.params.caption).map((c) => c.params.text || c.params.caption).join('\n----\n');
const toChat = (calls, id) => calls.filter((c) => c.params.chat_id === id);
const answers = (calls) => calls.filter((c) => c.method === 'answerCallbackQuery');
const kbButtons = (call) => (call.params.reply_markup?.keyboard || []).flat().map((b) => b.text);
const inlineData = (calls) => calls.flatMap((c) => (c.params.reply_markup?.inline_keyboard || []).flat().map((b) => b.callback_data)).filter(Boolean);

async function setSetting(key, value) {
  await press(OWNER, `Ae:global:-:${KEY_INDEX[key]}`);
  const out = await send(OWNER, value);
  assert.match(texts(out), /ذخیره شد/, `setting ${key}=${value} failed: ${texts(out)}`);
}

async function balanceOf(from) {
  return wallet.balances((await users.getByTgId(from.id)).id);
}

beforeEach(() => {
  mockDb.__reset(schema);
  api.__reset();
});

// ---------------------------------------------------------------- tests

test('start: registers user, welcome, main menu; admin row only for admins', async () => {
  const out = await send(ALI, '/start');
  assert.match(texts(out), /به شبکه روشا خوش آمدید/);
  // the banner is uploaded once, then reused by its file_id
  assert.equal(out[0].method, 'sendPhoto');
  assert.equal(typeof out[0].params.photo, 'object');
  const kb = kbButtons(out.at(-1));
  assert.ok(kb.includes(B.FINANCE) && kb.includes(B.ACTIVE_ADS) && !kb.includes(B.ADMIN));
  assert.equal(out.at(-1).params.reply_markup.keyboard[0][0].style, 'primary');
  const u = await users.getByTgId(ALI.id);
  assert.deepEqual([u.tg_id, u.first_name, u.last_name, u.username], [ALI.id, 'Ali', 'Test', 'ali_test']);
  const own = await send(OWNER, '/start');
  assert.ok(kbButtons(own.at(-1)).includes(B.ADMIN));
  assert.equal(own[0].params.photo, 'AgACbanner');
  const again = await send(ALI, '/start');
  assert.match(texts(again), /خوش آمدید/);
  // the photo failing falls back to a text message
  api.__failNext('sendPhoto', 400, 'Bad Request: wrong file');
  const fallback = await send(SARA, '/start');
  assert.ok(fallback.some((c) => c.method === 'sendMessage' && /خوش آمدید/.test(c.params.text)));
});

test('start: src_ deep link records the first-touch source once', async () => {
  await send(ALI, '/start src_insta_post1');
  assert.equal((await users.getByTgId(ALI.id)).source, 'insta_post1');
  await send(ALI, '/start src_other');
  assert.equal((await users.getByTgId(ALI.id)).source, 'insta_post1');
});

test('referral deep link attaches the referrer once', async () => {
  await send(ALI, '/start');
  const out = await send(SARA, `/start ref_${ALI.id}`);
  assert.match(texts(out), /لینک دعوت/);
  assert.equal(await users.countReferrals(await users.getByTgId(ALI.id)), 1);
  assert.equal((await users.getByTgId(SARA.id)).source, 'referral');
  const ref = await send(ALI, B.REFERRAL);
  assert.match(texts(ref), new RegExp(`start=ref_${ALI.id}`));
  assert.match(texts(ref), /دعوت‌شده‌ها: ۱/);
});

test('menus render: profile, help, support, finance, balance, rate board, ads, stats, top, history', async () => {
  await send(ALI, '/start');
  for (const b of [B.PROFILE, B.HELP, B.SUPPORT, B.FINANCE, B.BALANCE, B.RATE_BOARD, B.AD_STATUS, B.ACTIVE_ADS, B.TOP, B.HISTORY, B.MY_REQUESTS, B.TOOLBOX, B.MEDIA, B.REFERRAL]) {
    const out = await send(ALI, b);
    assert.ok(out.length >= 1, `no reply for ${b}`);
    assert.doesNotMatch(texts(out), /خطای موقت/, `error for ${b}`);
  }
  assert.match(texts(await send(ALI, B.PROFILE)), /900000001/);
  assert.match(texts(await send(ALI, B.ACTIVE_ADS)), /اول یک رسانه ثبت کنید/);
  assert.match(texts(await send(ALI, B.TOP)), /اولین نفر باشید/);
  assert.match(texts(await send(ALI, '/id')), /900000001/);
  const fin = await send(ALI, B.FINANCE);
  assert.ok(!kbButtons(fin.at(-1)).includes(B.DEPOSIT), 'phase 1 finance menu has no deposit');
  // notify toggle (in the profile)
  const t = await press(ALI, 'uS:notify');
  assert.match(texts(t), /اطلاعیه‌های ربات: خاموش/);
  assert.equal((await users.getByTgId(ALI.id)).notify, false);
  // old keyboards / free text: the new menu is sent
  const unknown = await send(ALI, '🟢 تبلیغ‌های فعال');
  assert.match(texts(unknown), /منو به‌روز شد/);
  assert.ok(kbButtons(unknown.at(-1)).includes(B.ACTIVE_ADS));
});

test('admin access: non-admins are refused everywhere', async () => {
  await send(ALI, '/start');
  const out = await press(ALI, 'Ah');
  assert.match(answers(out)[0].params.text, /فقط برای ادمین/);
  assert.match(texts(await send(ALI, B.ADMIN)), /فقط برای ادمین/);
  assert.match(texts(await send(ALI, '/admin')), /منو به‌روز شد/);
  for (const d of ['Amq', 'Ama:1', 'Aacq', 'Acp', 'Acn', 'Acs:1:paused']) assert.match(answers(await press(ALI, d)).at(0).params.text, /فقط برای ادمین/);
  assert.match(answers(await press(ALI, 'Ah')).at(0).params.text, /فقط برای ادمین/);
  assert.match(answers(await press(ALI, 'Aua:900000002')).at(0).params.text, /فقط برای ادمین/);
  assert.match(answers(await press(ALI, 'Ad')).at(0).params.text, /فقط برای ادمین/);
});

test('owner: settings edit, invalid input, clear', async () => {
  await send(OWNER, '/start');
  const home = await send(OWNER, '/admin');
  assert.ok(inlineData(home).includes('Ad'));
  const scope = await press(OWNER, 'As:global:-');
  assert.match(texts(scope), /تنظیمات کل پلتفرم/);
  await press(OWNER, `Ak:global:-:${KEY_INDEX['withdraw.min.tron']}`);
  await press(OWNER, `Ae:global:-:${KEY_INDEX['withdraw.min.tron']}`);
  assert.match(texts(await send(OWNER, 'abc')), /❌/);
  assert.match(texts(await send(OWNER, '۵')), /5.00 USDT/);
  await press(OWNER, `Ax:global:-:${KEY_INDEX['withdraw.min.tron']}`);
  assert.match(texts(await press(OWNER, `Ak:global:-:${KEY_INDEX['withdraw.min.tron']}`)), /0.00 USDT/);
  // ad type scope + campaign prompt
  assert.match(texts(await press(OWNER, 'As:adtype:member')), /ممبری/);
  assert.match(answers(await press(OWNER, 'As:adtype:hack')).at(0).params.text, /نامعتبر/);
  await press(OWNER, 'Ac');
  assert.match(texts(await send(OWNER, '99')), /کمپین پیدا نشد/);
  await send(OWNER, B.CANCEL);
  for (const d of ['Ast', 'Alog', 'Al:0', 'Ap:0', 'Aat']) assert.doesNotMatch(texts(await press(OWNER, d)), /خطای موقت/);
});

test('admin adjusts balance; user transfers by @username; double confirm acts once', async () => {
  await send(ALI, '/start');
  await send(SARA, '/start');
  await send(OWNER, '/start');
  await press(OWNER, 'Aadj');
  await send(OWNER, String(ALI.id));
  await send(OWNER, '20');
  const conf = await send(OWNER, 'test credit');
  assert.ok(inlineData(conf).includes('Auc:ok'));
  const done = await press(OWNER, 'Auc:ok');
  assert.match(texts(toChat(done, ALI.id)), /افزایش موجودی/);
  assert.equal((await balanceOf(ALI)).main, 20_000_000);

  await send(ALI, B.TRANSFER);
  assert.match(texts(await send(ALI, '@nobody_here')), /پیدا نشد/);
  assert.match(texts(await send(ALI, String(ALI.id))), /خودتان/);
  assert.match(texts(await send(ALI, '@SARA_TEST')), /Sara/);
  assert.match(texts(await send(ALI, '100')), /موجودی کافی نیست/);
  assert.match(texts(await send(ALI, '0.0000001')), /اعشار/);
  const c = await send(ALI, '۳٫۵');
  assert.match(texts(c), /تایید انتقال/);
  const ok = await press(ALI, 'uT:ok');
  assert.match(texts(ok), /انتقال انجام شد/);
  assert.match(texts(toChat(ok, SARA.id)), /واریز به کیف پول/);
  const again = await press(ALI, 'uT:ok');
  assert.match(answers(again)[0].params.text, /منقضی/);
  assert.equal((await balanceOf(ALI)).main, 16_500_000);
  assert.equal((await balanceOf(SARA)).main, 3_500_000);

  // transfer via the native user picker
  await send(ALI, B.TRANSFER);
  await send(ALI, null, { users_shared: { request_id: 1, users: [{ user_id: SARA.id }] } });
  await send(ALI, '1');
  await press(ALI, 'uT:ok');
  assert.equal((await balanceOf(SARA)).main, 4_500_000);

  // history shows entries with a pager-safe layout
  const h = await send(ALI, B.HISTORY);
  assert.match(texts(h), /انتقال وجه/);
});

test('menu button or cancel mid-form abandons the form', async () => {
  await send(ALI, '/start');
  await send(ALI, B.TRANSFER); // no balance → refused, no state
  await wallet.adminAdjust({ adminTgId: OWNER.id, user: await users.getByTgId(ALI.id), amount: 5_000_000, reason: 'x', idempotencyKey: 'k' });
  await send(ALI, B.TRANSFER);
  const r = await send(ALI, B.PROFILE);
  assert.match(texts(r), /پروفایل/);
  assert.match(texts(await send(ALI, '12345')), /منو به‌روز شد/);
  await send(ALI, B.TRANSFER);
  assert.match(texts(await send(ALI, B.CANCEL)), /لغو شد/);
  assert.equal((await balanceOf(ALI)).main, 5_000_000);
  // a photo where text is expected
  await send(ALI, B.TRANSFER);
  assert.match(texts(await send(ALI, null, { photo: [{ file_id: 'x' }] })), /به صورت متن/);
  // removed features are really gone
  await send(ALI, B.CANCEL);
  for (const gone of ['🕌 خیریه', '📝 چک']) assert.match(texts(await send(ALI, gone)), /منو به‌روز شد/);
  assert.match(answers(await press(ALI, 'uC:ok')).at(0).params.text, /منقضی/);
  const fin = await send(ALI, B.FINANCE);
  assert.ok(!kbButtons(fin.at(-1)).some((b) => /خیریه|چک/.test(b)));
});

test('withdraw: request holds funds, admins notified, approve pays out with fee', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  await admins.addAdmin(SARA.id, SARA, OWNER.id);
  await setSetting('withdraw.min.tron', '5');
  await setSetting('withdraw.fee.tron', '1');
  await wallet.adminAdjust({ adminTgId: OWNER.id, user: await users.getByTgId(ALI.id), amount: 30_000_000, reason: 'x', idempotencyKey: 'k' });

  const s = await send(ALI, B.WITHDRAW);
  // currency first (tether or tron), then the tether network: BEP20 before TRC20
  assert.deepEqual(inlineData(s), ['uW:cur:usdt', 'uW:cur:trx']);
  const nets = await press(ALI, 'uW:cur:usdt');
  assert.deepEqual(inlineData(nets), ['uW:net:bep20', 'uW:net:tron']);
  assert.match(texts(nets), /Binance Smart Chain \(BEP20\)/);
  await press(ALI, 'uW:net:tron');
  assert.match(texts(await send(ALI, 'not-an-address')), /معتبر نیست/);
  await send(ALI, 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  assert.match(texts(await send(ALI, '3')), /حداقل برداشت/);
  assert.match(texts(await send(ALI, '50')), /موجودی کافی نیست/);
  const conf = await send(ALI, '10');
  assert.match(texts(conf), /۹٫۰۰ تتر/); // receives amount - fee
  const done = await press(ALI, 'uW:ok');
  assert.match(texts(done), /درخواست برداشت ثبت شد/);
  assert.equal(toChat(done, OWNER.id).length, 1);
  assert.equal(toChat(done, SARA.id).length, 1);
  assert.deepEqual(await balanceOf(ALI), { main: 20_000_000, pending: 0, locked: 10_000_000 });

  const [req] = await payments.listPending();
  const ask = await press(OWNER, `Apa:${req.id}`);
  assert.match(texts(ask), /کد تراکنش/);
  assert.deepEqual(await balanceOf(ALI), { main: 20_000_000, pending: 0, locked: 10_000_000 }, 'nothing paid before the tx hash');
  assert.match(texts(await send(OWNER, '0xnot-a-hash')), /۶۴ کاراکتر/);
  const tx = 'c'.repeat(64);
  const appr = await send(OWNER, tx);
  assert.match(texts(toChat(appr, ALI.id)), /برداشت شما انجام شد/);
  assert.match(texts(toChat(appr, ALI.id)), new RegExp(tx));
  assert.equal((await payments.getRequest(req.id)).txid, tx);
  assert.deepEqual(await balanceOf(ALI), { main: 20_000_000, pending: 0, locked: 0 });
  // second admin pressing the stale button
  const late = await press(SARA, `Apa:${req.id}`);
  assert.match(answers(late)[0].params.text, /قبلاً بررسی شده/);
});

test('deposit: request with txid, admin rejects with a reason, user is told', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  assert.match(texts(await send(ALI, B.DEPOSIT)), /غیرفعال/); // no address configured yet
  await setSetting('deposit.address.tron', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  await setSetting('deposit.min.tron', '10');
  await send(ALI, B.DEPOSIT);
  const net = await press(ALI, 'uD:net:tron');
  assert.match(texts(net), /TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE/);
  assert.match(texts(await send(ALI, '5')), /حداقل واریز/);
  await send(ALI, '25');
  assert.match(texts(await send(ALI, '0x123')), /۶۴ کاراکتر/);
  await send(ALI, 'a'.repeat(64));
  const done = await press(ALI, 'uD:ok');
  assert.match(texts(done), /درخواست واریز ثبت شد/);
  const [req] = await payments.listPending();
  await press(OWNER, `Apv:${req.id}`);
  await press(OWNER, `Apr:${req.id}`);
  const rej = await send(OWNER, 'تراکنش پیدا نشد');
  assert.match(texts(toChat(rej, ALI.id)), /رد شد/);
  assert.match(texts(toChat(rej, ALI.id)), /تراکنش پیدا نشد/);
  assert.equal((await balanceOf(ALI)).main, 0);
  // approve path
  await send(ALI, B.DEPOSIT);
  await press(ALI, 'uD:net:tron');
  await send(ALI, '25');
  await send(ALI, 'b'.repeat(64));
  await press(ALI, 'uD:ok');
  const [req2] = await payments.listPending();
  const ok = await press(OWNER, `Apa:${req2.id}`);
  assert.match(texts(toChat(ok, ALI.id)), /واریز شما تایید شد/);
  assert.equal((await balanceOf(ALI)).main, 25_000_000);
});

test('owner manages admins: add by id/picker, list shows name+id+username, remove; admins cannot', async () => {
  await send(OWNER, '/start');
  await send(SARA, '/start');
  const list = await press(OWNER, 'Ad');
  assert.match(texts(list), /AMISEF/);
  assert.match(texts(list), /814256165/);
  assert.match(texts(list), /@Alferd_NobeL/);
  await press(OWNER, 'Ada');
  const conf = await send(OWNER, String(SARA.id));
  assert.match(texts(conf), /sara_test/);
  const added = await press(OWNER, 'Adc:ok');
  assert.match(texts(added), /به ادمین‌ها اضافه شد/);
  assert.ok(added.some((c) => c.method === 'setMyCommands' && c.params.scope?.chat_id === SARA.id));
  assert.equal(await admins.isAdmin(SARA.id), true);
  const listed = texts(await press(OWNER, 'Ad'));
  for (const s of ['Sara', '900000002', '@sara_test']) assert.ok(listed.includes(s), `admin list missing ${s}`);

  // via native picker, someone who never started the bot
  await press(OWNER, 'Ada');
  await send(OWNER, null, { users_shared: { request_id: 4, users: [{ user_id: REZA.id, first_name: 'Reza', username: 'reza_x' }] } });
  await press(OWNER, 'Adc:ok');
  assert.equal((await admins.getAdmin(REZA.id)).username, 'reza_x');

  // a non-owner admin can open the panel but not admin management
  const sh = await send(SARA, '/admin');
  assert.ok(!inlineData(sh).includes('Ad'));
  assert.match(answers(await press(SARA, 'Ad')).at(0).params.text, /فقط برای مالک/);
  assert.match(answers(await press(SARA, `Adx:${REZA.id}`)).at(0).params.text, /فقط برای مالک/);

  await press(OWNER, `Adr:${SARA.id}`);
  await press(OWNER, `Adx:${SARA.id}`);
  assert.equal(await admins.isAdmin(SARA.id), false);
  assert.match(answers(await press(SARA, 'Ah')).at(0).params.text, /فقط برای ادمین/);
  // the owner can't be removed
  assert.match(answers(await press(OWNER, `Adr:${OWNER.id}`)).at(0).params.text, /پیدا نشد/);
});

test('ban: banned user is blocked; admins cannot be banned', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  const card = await press(OWNER, `Au:${ALI.id}`);
  assert.match(texts(card), /پرونده کاربر/);
  await press(OWNER, `Aub:${ALI.id}`);
  assert.match(texts(await send(ALI, B.PROFILE)), /مسدود/);
  assert.match(answers(await press(ALI, 'uH:0')).at(0).params.text, /مسدود/);
  await press(OWNER, `Aub:${ALI.id}`);
  assert.match(texts(await send(ALI, B.PROFILE)), /پروفایل/);
  assert.doesNotMatch(texts(await send(ALI, B.PROFILE)), /مسدود/);
  assert.match(answers(await press(OWNER, `Aub:${OWNER.id}`)).at(0).params.text, /ادمین‌ها را نمی‌توان/);
});

test('admin search, user list, direct message, user history', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  await send(SARA, '/start');
  await press(OWNER, 'Asr');
  assert.match(texts(await send(OWNER, 'sara')), /پرونده کاربر/);
  assert.match(texts(await press(OWNER, 'Al:0')), /لیست کاربران/);
  await press(OWNER, `Aum:${ALI.id}`);
  const dm = await send(OWNER, 'سلام <تست> & خوش آمدید');
  assert.match(texts(toChat(dm, ALI.id)), /&lt;تست&gt; &amp;/);
  assert.doesNotMatch(texts(await press(OWNER, `Auh:${ALI.id}:0`)), /خطای موقت/);
});

test('broadcast reaches active users and skips muted ones', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  await send(SARA, '/start');
  await press(SARA, 'uS:notify'); // Sara mutes
  await press(OWNER, 'Ab');
  const d = await send(OWNER, 'اطلاعیه مهم');
  const start = inlineData(d).find((x) => x.startsWith('Abs:'));
  const run = await press(OWNER, start);
  const copies = run.filter((c) => c.method === 'copyMessage').map((c) => c.params.chat_id);
  assert.deepEqual(copies.sort(), [ALI.id, OWNER.id].sort());
  assert.match(texts(run), /تمام شد/);
  assert.match(answers(await press(OWNER, start)).at(0).params.text, /تمام شده/);
});

test('duplicate update delivery runs once; failures are caught and reported', async () => {
  const message = { message_id: 1, date: 0, from: ALI, chat: { id: ALI.id, type: 'private' }, text: '/start' };
  await handleMessageDefault(message, { update: { update_id: 5555, message } });
  const mark = api.__calls.length;
  await handleMessageDefault(message, { update: { update_id: 5555, message } });
  assert.equal(api.__calls.length, mark);

  // a group chat is ignored
  const g = await handleMessageDefault({ ...message, chat: { id: -100, type: 'group' } }, { update: { update_id: 5556 } });
  assert.equal(g, undefined);

  // the Bot API failing mid-handler doesn't throw out of the handler
  api.__failNext('sendMessage', 400, 'Bad Request: chat not found');
  await assert.doesNotReject(send(ALI, B.PROFILE));
});

test('test mode records calls instead of sending', async () => {
  const message = { message_id: 1, date: 0, from: ALI, chat: { id: ALI.id, type: 'private' }, text: '/start' };
  const mark = api.__calls.length;
  const calls = await handleMessageDefault(message, { test: true });
  assert.equal(api.__calls.length, mark, 'nothing may reach the real api in test mode');
  assert.equal(calls[0].method, 'sendPhoto');
  assert.match(calls[0].caption, /خوش آمدید/);
});

test('withdraw in TRX: tron address, paid at the day rate, fee from its own settings', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  await setSetting('withdraw.min.trx', '5');
  await setSetting('withdraw.fee.trx', '1');
  await wallet.adminAdjust({ adminTgId: OWNER.id, user: await users.getByTgId(ALI.id), amount: 30_000_000, reason: 'x', idempotencyKey: 'k-trx' });
  await send(ALI, B.WITHDRAW);
  const step = await press(ALI, 'uW:cur:trx');
  assert.match(texts(step), /ترون \(TRX\)/);
  assert.match(texts(step), /نرخ روز/);
  assert.match(texts(await send(ALI, '0x' + 'a'.repeat(40))), /معتبر نیست/); // BEP20 address refused
  await send(ALI, 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  const conf = await send(ALI, '10');
  assert.match(texts(conf), /معادل/);
  await press(ALI, 'uW:ok');
  const [req] = await payments.listPending();
  assert.equal(req.network, 'trx');
  assert.equal(req.amount, 10_000_000);
  assert.equal(req.fee, 1_000_000);
});

test('menus: finance has no rate board or my requests; top is renamed; keyboard can be hidden', async () => {
  await send(ALI, '/start');
  const fin = await send(ALI, B.FINANCE);
  const kb = fin.flatMap((c) => (c.params.reply_markup?.keyboard || []).flat().map((b) => b.text));
  assert.ok(kb.includes(B.WITHDRAW) && !kb.includes('📈 نرخ‌ها') && !kb.includes('📋 درخواست‌های من'));
  assert.equal(fin.find((c) => c.params.reply_markup?.keyboard)?.params.reply_markup.is_persistent, false);
  assert.equal(B.TOP, '🏆 نفرات برتر');
});
