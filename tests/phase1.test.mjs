// Phase 1: publisher network. Pure rules, then full flows through the real handlers.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import * as mockDb from './sdk-mock/db.mjs';
import { api } from './sdk-mock/sdk.mjs';
import * as schema from '../tgcloud/schema.js';
import handleMessage from '../tgcloud/handlers/message.js';
import handleCallback from '../tgcloud/handlers/callback_query.js';
import handleChatMember from '../tgcloud/handlers/chat_member.js';
import { B } from '../tgcloud/lib/bot/ui.js';
import { KEY_INDEX } from '../tgcloud/lib/core/settings_registry.js';
import * as p1 from '../tgcloud/lib/core/phase1.js';
import { bar, fa, usdtFa } from '../tgcloud/lib/core/format.js';
import * as users from '../tgcloud/lib/services/users.js';
import * as wallet from '../tgcloud/lib/services/wallet.js';
import * as network from '../tgcloud/lib/services/network.js';
import * as outbox from '../tgcloud/lib/services/outbox.js';
import * as bridge from '../tgcloud/lib/services/bridge.js';
import * as ledger from '../tgcloud/lib/services/ledger.js';
import { runJobs } from '../tgcloud/lib/services/jobs.js';
import { createIo } from '../tgcloud/lib/tg/io.js';
import { get, run, all } from '../tgcloud/lib/services/db.js';

// ---------------------------------------------------------------- pure rules

test('phase1: signatures verify, expire and reject tampering', async () => {
  const s = 'x'.repeat(40);
  const sig = await p1.sign(s, '1000', '{"a":1}');
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(await p1.verify(s, '1000', sig, '{"a":1}', 1100), true);
  assert.equal(await p1.verify(s, '1000', sig, '{"a":2}', 1100), false);
  assert.equal(await p1.verify(s, '1000', sig, '{"a":1}', 1000 + 301), false);
  assert.equal(await p1.verify('', '1000', sig, '{"a":1}', 1000), false);
  assert.equal(await p1.verify(s, 'abc', sig, '{"a":1}', 1000), false);
});

test('phase1: link names, channel refs, bot usernames', () => {
  assert.equal(p1.linkName(12, 7), 'r12c7');
  assert.deepEqual(p1.parseLinkName('r12c7'), [12, 7]);
  for (const bad of [null, '', 'r12', 'xr1c2', 'r1c2x']) assert.equal(p1.parseLinkName(bad), null);
  assert.equal(p1.parseChannelRef('https://t.me/mychan'), '@mychan');
  assert.equal(p1.parseChannelRef('t.me/mychan/'), '@mychan');
  assert.equal(p1.parseChannelRef('@mychan'), '@mychan');
  assert.equal(p1.parseChannelRef('-100۱۲۳۴۵۶۷'), -1001234567);
  for (const bad of ['mychan', '@ab', 'https://evil.com/x', '-12345']) assert.equal(p1.parseChannelRef(bad), null);
  assert.equal(p1.parseBotUsername('@my_shop_bot'), 'my_shop_bot');
  assert.equal(p1.parseBotUsername('https://t.me/CoolBot'), 'CoolBot');
  assert.equal(p1.parseBotUsername('@notabot_x'), null);
});

test('phase1: withdraw split, join decision, refill window, recheck schedule, member changes', () => {
  assert.equal(p1.withdrawSplit(10, 1), 9);
  assert.throws(() => p1.withdrawSplit(1, 1));
  assert.throws(() => p1.withdrawSplit(0, 0));
  assert.equal(p1.joinDecision(0, 5, 1), 'refill');
  assert.equal(p1.joinDecision(4, 5, 0), 'charge');
  assert.equal(p1.joinDecision(5, 5, 0), 'ignore');
  assert.equal(p1.refillEligible(true, 7, 0, 7 * 86400), true);
  assert.equal(p1.refillEligible(true, 7, 0, 7 * 86400 + 1), false);
  assert.equal(p1.refillEligible(false, 7, 0, 10), false);
  assert.equal(p1.nextCheckAt(1000, [72, 24, 0], 0), 1000 + 24 * 3600);
  assert.equal(p1.nextCheckAt(1000, [72, 24], 1), 1000 + 72 * 3600);
  assert.equal(p1.nextCheckAt(1000, [72, 24], 2), null);
  assert.equal(p1.memberChange({ status: 'left' }, { status: 'member' }), 'join');
  assert.equal(p1.memberChange({ status: 'member' }, { status: 'kicked' }), 'leave');
  assert.equal(p1.memberChange({ status: 'restricted', is_member: true }, { status: 'left' }), 'leave');
  assert.equal(p1.memberChange({ status: 'member' }, { status: 'administrator' }), null);
});

test('phase1: Persian display helpers', () => {
  assert.equal(fa(12345), '۱۲٬۳۴۵');
  assert.equal(fa('40%'), '۴۰٪');
  assert.equal(usdtFa(12_500_000), '۱۲٫۵۰ تتر');
  assert.equal(usdtFa(15_000), '۰٫۰۱۵ تتر');
  assert.equal(bar(4, 10), '▰▰▰▰▱▱▱▱▱▱ ۴۰٪');
  assert.equal(bar(0, 0), '▱▱▱▱▱▱▱▱▱▱ ۰٪');
});

// ---------------------------------------------------------------- flow harness

const BOT_ID = 8889825157;
const OWNER = { id: 814256165, first_name: 'AMISEF', username: 'Alferd_NobeL' };
const ALI = { id: 900000001, first_name: 'Ali', username: 'ali_test' };
const SARA = { id: 900000002, first_name: 'Sara' };
const PUB_CHAN = { id: -1001111111111, type: 'channel', title: 'Ali Channel', username: 'alichan' };
const ADV_CHAN = { id: -1002222222222, type: 'channel', title: 'Advertiser', username: 'advchan' };
const RATE = 15_000; // 0.015 USDT, founding tier

let updateId = 1000;
let msgId = 1;
let botAdmin = true;
const members = new Map(); // `${chat}:${user}` → status

const since = (mark) => api.__calls.slice(mark);
const texts = (calls) => calls.map((c) => c.params.text || c.params.caption).filter(Boolean).join('\n----\n');
const toChat = (calls, id) => calls.filter((c) => c.params.chat_id === id);
const toast = (calls) => calls.find((c) => c.method === 'answerCallbackQuery')?.params.text || '';

async function send(from, text) {
  const mark = api.__calls.length;
  const message = { message_id: ++msgId, date: 0, from, chat: { id: from.id, type: 'private' }, text };
  await handleMessage(message, { update: { update_id: ++updateId, message } });
  return since(mark);
}

async function press(from, data) {
  const mark = api.__calls.length;
  const cb = { id: `cb${++updateId}`, from, data, message: { message_id: 777, chat: { id: from.id, type: 'private' }, date: 0 } };
  await handleCallback(cb, { update: { update_id: updateId, callback_query: cb } });
  return since(mark);
}

async function memberUpdate(chat, userId, oldStatus, newStatus, linkName = null, id = ++updateId) {
  const u = {
    chat: { id: chat.id, type: 'channel', title: chat.title },
    from: { id: userId, first_name: 'Joiner' },
    date: 0,
    old_chat_member: { status: oldStatus, user: { id: userId, is_bot: false, first_name: 'Joiner' } },
    new_chat_member: { status: newStatus, user: { id: userId, is_bot: false, first_name: 'Joiner' } },
    ...(linkName ? { invite_link: { invite_link: `https://t.me/+${linkName}`, name: linkName, creator: { id: BOT_ID }, is_primary: false, is_revoked: false, creates_join_request: false } } : {}),
  };
  members.set(`${chat.id}:${userId}`, newStatus);
  await handleChatMember(u, { update: { update_id: id, chat_member: u } });
}

async function setSetting(key, value) {
  await press(OWNER, `Ae:global:-:${KEY_INDEX[key]}`);
  const out = await send(OWNER, value);
  assert.match(texts(out), /ذخیره شد/, `setting ${key}=${value} failed: ${texts(out)}`);
}

const userOf = (tg) => users.getByTgId(tg.id);
const bal = async (tg) => wallet.balances((await userOf(tg)).id);

function installChannels() {
  const chats = { '@alichan': PUB_CHAN, [PUB_CHAN.id]: PUB_CHAN, '@advchan': ADV_CHAN, [ADV_CHAN.id]: ADV_CHAN };
  api.__on('getChat', (p) => {
    const chat = chats[p.chat_id];
    if (!chat) return api.__throw(400, 'Bad Request: chat not found');
    return chat;
  });
  api.__on('getChatMember', (p) => {
    if (p.user_id === BOT_ID) return botAdmin ? { status: 'administrator', can_invite_users: true, user: { id: BOT_ID } } : { status: 'member', user: { id: BOT_ID } };
    if (p.user_id === ALI.id && p.chat_id === PUB_CHAN.id) return { status: 'creator', user: { id: ALI.id } };
    const s = members.get(`${p.chat_id}:${p.user_id}`);
    if (s === 'error') return api.__throw();
    return { status: s || 'left', user: { id: p.user_id } };
  });
  api.__on('getChatMemberCount', () => 5000);
  api.__on('createChatInviteLink', (p) => ({ invite_link: `https://t.me/+${p.name}`, name: p.name, creator: { id: BOT_ID } }));
}

beforeEach(() => {
  mockDb.__reset(schema);
  api.__reset();
  members.clear();
  botAdmin = true;
  installChannels();
});

/** Owner configured, Ali's channel approved (founding), a campaign on the advertiser's channel. */
async function setupNetwork({ holdDays = '2', penalty = '0.005', quota = '3' } = {}) {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  await setSetting('publisher.rate', 'تازه‌کار=0.01, معمولی=0.012, سینیور=0.015');
  await setSetting('hold.days', holdDays);
  await setSetting('leave.penalty', penalty);
  await setSetting('founding.enabled', 'روشن');
  await setSetting('founding.slots', '1');
  // register
  await press(ALI, 'mdA:channel');
  await send(ALI, 'https://t.me/alichan');
  const reg = await press(ALI, 'mdC:0');
  assert.match(texts(reg), /ثبت شد/);
  assert.match(texts(toChat(reg, OWNER.id)), /رسانه جدید/);
  const media = await get('SELECT * FROM media WHERE chat_id = :c', { c: PUB_CHAN.id });
  assert.equal(media.status, 'pending');
  assert.equal(media.members, 5000);
  // approve
  const q = await press(OWNER, 'Amq');
  assert.match(texts(q), /Ali Channel/);
  const ok = await press(OWNER, `Ama:${media.id}`);
  assert.match(texts(toChat(ok, ALI.id)), /تایید شد/);
  assert.match(texts(toChat(ok, ALI.id)), /مؤسس/);
  // campaign
  await press(OWNER, 'Acn');
  await press(OWNER, 'Act:member');
  await send(OWNER, '@advchan');
  await send(OWNER, quota);
  await send(OWNER, '0.02');
  const started = await press(OWNER, 'Acc:ok');
  assert.match(texts(started), /کمپین شروع شد/);
  const camp = await get('SELECT * FROM net_campaigns ORDER BY id DESC LIMIT 1');
  assert.equal(camp.status, 'running');
  return { media: await get('SELECT * FROM media WHERE id = :id', { id: media.id }), camp, link: p1.linkName(media.id, camp.id) };
}

// ---------------------------------------------------------------- flows

test('media: channel registration needs the bot as admin; bots and proxies; duplicates refused', async () => {
  await send(ALI, '/start');
  botAdmin = false;
  await press(ALI, 'mdA:channel');
  assert.match(texts(await send(ALI, 'not a channel')), /معتبر نیست/);
  await send(ALI, '@alichan');
  assert.match(texts(await press(ALI, 'mdC:0')), /ادمین کانال کنید/);
  botAdmin = true;
  await press(ALI, 'mdA:channel');
  await send(ALI, '@alichan');
  assert.match(texts(await press(ALI, 'mdC:1')), /ثبت شد/);
  await press(ALI, 'mdA:channel');
  await send(ALI, '@alichan');
  assert.match(texts(await press(ALI, 'mdC:1')), /قبلاً ثبت شده/);
  // a bot: username must end with bot, then the declared size
  await press(ALI, 'mdA:bot');
  assert.match(texts(await send(ALI, '@shop')), /bot/);
  await send(ALI, '@my_shop_bot');
  assert.match(texts(await send(ALI, 'many')), /فقط عدد/);
  await send(ALI, '۵۰۰۰۰');
  await press(ALI, 'mdC:2');
  const bot = await get(`SELECT * FROM media WHERE kind = 'bot'`);
  assert.equal(bot.declared_users, 50000);
  assert.match(bot.api_key, /^[0-9a-f]{64}$/);
  // a proxy
  await press(ALI, 'mdA:proxy');
  await send(ALI, 'proxy.example.com');
  await send(ALI, '1000');
  await press(ALI, 'mdC:0');
  const list = texts(await send(ALI, B.MEDIA));
  for (const s of ['Ali Channel', '@my_shop_bot', 'proxy.example.com', 'در حال بررسی']) assert.ok(list.includes(s), `media list missing ${s}`);
  // the category button is single-use
  assert.match(toast(await press(ALI, 'mdC:0')), /منقضی/);
});

test('review: reject with a reason; founding slots are never exceeded', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  await send(SARA, '/start');
  await setSetting('founding.enabled', 'روشن');
  await setSetting('founding.slots', '1');
  await setSetting('founding.tier', 'معمولی');
  for (const u of [ALI, SARA]) {
    await press(u, 'mdA:bot');
    await send(u, `@${u.first_name.toLowerCase()}_newsbot`);
    await send(u, '100');
    await press(u, 'mdC:0');
  }
  const [m1, m2] = await all('SELECT * FROM media ORDER BY id');
  await press(OWNER, `Ama:${m1.id}`);
  assert.match(toast(await press(OWNER, `Ama:${m1.id}`)), /قبلاً بررسی شده/);
  await press(OWNER, `Amr:${m2.id}`);
  const rej = await send(OWNER, 'کاربر کم دارد');
  assert.match(texts(toChat(rej, SARA.id)), /کاربر کم دارد/);
  assert.equal((await get('SELECT status FROM media WHERE id = :id', { id: m2.id })).status, 'rejected');
  const ali = await userOf(ALI);
  assert.equal(ali.is_founding, true);
  assert.equal(ali.publisher_tier, 'معمولی');
  assert.match(texts(await send(ALI, B.PROFILE)), /مؤسس/);
  // Sara's next approved media cannot take a second founding slot
  await press(SARA, 'mdA:proxy');
  await send(SARA, '1.2.3.4');
  await send(SARA, '10');
  await press(SARA, 'mdC:0');
  const m3 = await get(`SELECT * FROM media WHERE kind = 'proxy'`);
  const ok = await press(OWNER, `Ama:${m3.id}`);
  assert.doesNotMatch(texts(toChat(ok, SARA.id)), /مؤسس/);
  assert.equal((await userOf(SARA)).is_founding, false);
  assert.match(texts(await press(OWNER, 'Aacq')), /مؤسس‌ها: 1 از 1/);
});

test('member ads: link per channel, join credits pending, duplicates and strangers ignored, leave reverses', async () => {
  const { camp, link } = await setupNetwork();
  // the publisher sees the campaign and their rate
  await send(ALI, B.ACTIVE_ADS);
  const ads = await press(ALI, 'as:member');
  assert.match(texts(ads), /Advertiser/);
  assert.match(texts(ads), /۰٫۰۱۵ تتر/);
  const l1 = await press(ALI, `lk:${camp.id}`);
  assert.match(texts(l1), new RegExp(`https://t.me/\\+${link}`));
  await press(ALI, `lk:${camp.id}`);
  assert.equal(api.__calls.filter((c) => c.method === 'createChatInviteLink').length, 1, 'link is created once');

  // a join through the link pays into "pending"
  await memberUpdate(ADV_CHAN, 7001, 'left', 'member', link);
  assert.deepEqual(await bal(ALI), { main: 0, pending: RATE, locked: 0 });
  assert.equal((await network.getCampaign(camp.id)).delivered, 1);
  // the same update twice, a re-join, a join without a link, a join through a foreign link: no extra pay
  const dupId = ++updateId;
  await memberUpdate(ADV_CHAN, 7002, 'left', 'member', link, dupId);
  await memberUpdate(ADV_CHAN, 7002, 'left', 'member', link, dupId);
  await memberUpdate(ADV_CHAN, 7001, 'left', 'member', link);
  await memberUpdate(ADV_CHAN, 7003, 'left', 'member');
  await memberUpdate(ADV_CHAN, 7004, 'left', 'member', 'r999c999');
  assert.deepEqual(await bal(ALI), { main: 0, pending: 2 * RATE, locked: 0 });
  // strangers joining are not registered as bot users
  assert.equal(await users.getByTgId(7001), null);
  // security: the right link name in the WRONG channel (the publisher's own) never pays
  await memberUpdate(PUB_CHAN, 7005, 'left', 'member', link);
  assert.deepEqual(await bal(ALI), { main: 0, pending: 2 * RATE, locked: 0 });
  // security: a link with the right name in the right channel, but not created by this bot
  const forged = {
    chat: { id: ADV_CHAN.id, type: 'channel' },
    from: { id: 7006 },
    date: 0,
    old_chat_member: { status: 'left', user: { id: 7006, is_bot: false } },
    new_chat_member: { status: 'member', user: { id: 7006, is_bot: false } },
    invite_link: { invite_link: 'https://t.me/+fake', name: link, creator: { id: 12345 } },
  };
  await handleChatMember(forged, { update: { update_id: ++updateId, chat_member: forged } });
  assert.deepEqual(await bal(ALI), { main: 0, pending: 2 * RATE, locked: 0 });

  // a leave during the hold: earning taken back; penalty skipped (main is empty)
  await memberUpdate(ADV_CHAN, 7002, 'member', 'left');
  assert.deepEqual(await bal(ALI), { main: 0, pending: RATE, locked: 0 });
  assert.equal((await get('SELECT status FROM joins WHERE user_tg_id = 7002')).status, 'left');
  // stats and history
  const st = texts(await send(ALI, B.AD_STATUS));
  assert.match(st, /از ابتدا: ۲/);
  assert.match(st, /ماندگاری عضوها: ۵۰٪/);
  assert.match(texts(await send(ALI, B.HISTORY)), /برگشت درآمد/);
  assert.match(texts(await send(ALI, B.TOP)), /Al•••/);
  assert.equal(await ledger.systemBalance('network:payouts'), -RATE);
});

test('hold release, penalty after release, quota closes the campaign', async () => {
  const { camp, link } = await setupNetwork({ quota: '2' });
  await memberUpdate(ADV_CHAN, 8001, 'left', 'member', link);
  await memberUpdate(ADV_CHAN, 8002, 'left', 'member', link);
  // the quota is full: the campaign closes and a third join is not paid
  assert.equal((await network.getCampaign(camp.id)).status, 'done');
  await memberUpdate(ADV_CHAN, 8003, 'left', 'member', link);
  assert.equal((await all('SELECT id FROM joins')).length, 2);
  assert.match(toast(await press(ALI, `lk:${camp.id}`)), /دیگر فعال نیست/);

  // nothing is released before the hold ends
  assert.equal(await network.releaseDue(), 0);
  await run('UPDATE joins SET held_until = 0');
  // opening the finance menu releases the publisher's due earnings
  await send(ALI, B.FINANCE);
  assert.deepEqual(await bal(ALI), { main: 2 * RATE, pending: 0, locked: 0 });
  assert.equal(await network.releaseDue(), 0, 'released once');

  // a leave after release keeps the earning but costs the penalty
  await memberUpdate(ADV_CHAN, 8001, 'member', 'kicked');
  assert.deepEqual(await bal(ALI), { main: 2 * RATE - 5_000, pending: 0, locked: 0 });
  assert.equal(await ledger.systemBalance('platform:penalties'), 5_000);
  await memberUpdate(ADV_CHAN, 8001, 'member', 'left');
  assert.equal(await ledger.systemBalance('platform:penalties'), 5_000, 'one penalty per join');
});

test('no hold: earnings are available at once; no rate for the tier: not credited', async () => {
  const { link } = await setupNetwork({ holdDays: '0' });
  await memberUpdate(ADV_CHAN, 9001, 'left', 'member', link);
  assert.deepEqual(await bal(ALI), { main: RATE, pending: 0, locked: 0 });
  await setSetting('publisher.rate', 'تازه‌کار=0.01');
  await memberUpdate(ADV_CHAN, 9002, 'left', 'member', link);
  assert.deepEqual(await bal(ALI), { main: RATE, pending: 0, locked: 0 });
  await send(ALI, B.ACTIVE_ADS);
  assert.match(texts(await press(ALI, 'as:member')), /تبلیغ فعالی نیست/);
});

test('recheck: a missed leave is caught, an error postpones, a member moves to the next check', async () => {
  const { link } = await setupNetwork();
  await setSetting('recheck.enabled', 'روشن');
  await setSetting('recheck.hours', '1, 48');
  await memberUpdate(ADV_CHAN, 9101, 'left', 'member', link);
  await memberUpdate(ADV_CHAN, 9102, 'left', 'member', link);
  await memberUpdate(ADV_CHAN, 9103, 'left', 'member', link);
  const j0 = await get('SELECT * FROM joins WHERE user_tg_id = 9101');
  assert.equal(j0.next_check_at, j0.joined_at + 3600);
  await run('UPDATE joins SET next_check_at = 1');
  members.set(`${ADV_CHAN.id}:9101`, 'left'); // left without an update reaching us
  members.set(`${ADV_CHAN.id}:9102`, 'error');
  assert.equal(await network.recheckDue(createIo()), 3);
  const [a, b, c] = await all('SELECT * FROM joins ORDER BY user_tg_id');
  assert.equal(a.status, 'left');
  assert.equal(b.status, 'active');
  assert.ok(b.next_check_at > 1000, 'postponed by an hour');
  assert.equal(b.checks_done, 0);
  assert.equal(c.checks_done, 1);
  assert.equal(c.next_check_at, c.joined_at + 48 * 3600);
  assert.deepEqual(await bal(ALI), { main: 0, pending: 2 * RATE, locked: 0 });
});

test('admin campaigns: bot must be admin with invite rights; pause hides, resume shows', async () => {
  await send(OWNER, '/start');
  botAdmin = false;
  await press(OWNER, 'Acn');
  await press(OWNER, 'Act:member');
  assert.match(texts(await send(OWNER, '@advchan')), /ادمین کانال باشد/);
  botAdmin = true;
  await send(OWNER, '@advchan');
  assert.match(texts(await send(OWNER, '0')), /بین ۱ و/);
  await send(OWNER, '10');
  await send(OWNER, '0');
  await press(OWNER, 'Acc:ok');
  const camp = await get('SELECT * FROM net_campaigns');
  assert.equal(camp.quota, 10);
  assert.match(texts(await press(OWNER, 'Acp')), /Advertiser/);
  await press(OWNER, `Acs:${camp.id}:paused`);
  assert.equal((await network.running()).length, 0);
  await press(OWNER, `Acs:${camp.id}:running`);
  assert.equal((await network.running()).length, 1);
  await press(OWNER, `Acs:${camp.id}:cancelled`);
  assert.equal((await network.getCampaign(camp.id)).status, 'cancelled');
  assert.match(toast(await press(OWNER, `Acs:${camp.id}:running`)), /ممکن نیست/);
});

test('bridge: campaigns from the advertiser bot send signed join/leave events with retries', async () => {
  await setupNetwork();
  const ext = await network.upsertCampaign({ id: 77, ad_type: 'member', chat_id: ADV_CHAN.id, username: 'advchan', title: 'From advertiser', unit_price: 50_000, quota: 10, status: 'running' });
  assert.equal(ext.ext_id, 77);
  const again = await network.upsertCampaign({ id: 77, ad_type: 'member', chat_id: ADV_CHAN.id, title: 'Renamed', unit_price: 50_000, quota: 12, status: 'running' });
  assert.equal(again.id, ext.id);
  assert.equal(again.quota, 12);
  // the higher bid runs first
  assert.equal((await network.running())[0].id, ext.id);
  const media = await get('SELECT * FROM media');
  await memberUpdate(ADV_CHAN, 9201, 'left', 'member', p1.linkName(media.id, ext.id));
  await memberUpdate(ADV_CHAN, 9201, 'member', 'left');
  const rows = await all('SELECT * FROM outbox ORDER BY id');
  assert.equal(rows.length, 2);
  const ev = JSON.parse(rows[0].payload).events[0];
  assert.deepEqual([ev.type, ev.campaign_id, ev.event_id], ['join', 77, 'join:77:9201']);
  assert.equal(JSON.parse(rows[1].payload).events[0].type, 'leave');

  // bridge off: kept
  await setSetting('bridge.peer_url', 'خالی');
  assert.equal(await outbox.flushOnce(), 0);
  const secret = 'k'.repeat(40);
  await setSetting('bridge.peer_url', '@RoshaAgencybot');
  await setSetting('bridge.secret', secret);
  assert.match(texts(await press(OWNER, `Ak:global:-:${KEY_INDEX['bridge.secret']}`)), /•••• kkkk/);
  // the secret never appears in the audit log
  assert.ok(!JSON.stringify(await all('SELECT * FROM audit_log')).includes(secret));
  assert.doesNotMatch(texts(await press(OWNER, 'Alog')), new RegExp(secret));

  // Telegram refuses the first send: the event waits with back-off, order is kept
  api.__reset();
  api.__fail('sendMessage', 403, 'Forbidden: bot-to-bot communication is disabled');
  assert.equal(await outbox.flushOnce(), 0);
  const r0 = await get('SELECT * FROM outbox WHERE id = :id', { id: rows[0].id });
  assert.equal(r0.attempts, 1);
  assert.match(r0.last_error, /bot-to-bot/);
  await run('UPDATE outbox SET next_try_at = 0');
  api.__on('sendMessage', undefined);
  assert.equal(await outbox.flushOnce(), 2);
  assert.equal(await outbox.pendingCount(), 0);
  const sent = api.__calls.filter((c) => c.method === 'sendMessage');
  assert.equal(sent.at(-1).params.chat_id, '@RoshaAgencybot');
  const decoded = await bridge.decode(sent.at(-2).params.text, secret);
  assert.deepEqual([decoded.path, decoded.body.events[0].event_id], ['/bridge/events', 'join:77:9201']);
  assert.equal(await bridge.decode(sent.at(-2).params.text, 'z'.repeat(40)), null, 'signed with the shared secret');
  assert.equal(outbox.backoff(1), 2);
  assert.equal(outbox.backoff(20), 256);

  // owner-only job runner
  assert.match(texts(await send(OWNER, '/jobs')), /کارهای پس‌زمینه/);
  assert.match(texts(await send(ALI, '/jobs')), /منو به‌روز شد/);
  assert.deepEqual(Object.keys(await runJobs(createIo(), { force: true })), ['released', 'rechecked', 'rotated', 'posts', 'settled', 'sent']);
});

test('settings: bridge and founding values are validated', async () => {
  await send(OWNER, '/start');
  await press(OWNER, `Ae:global:-:${KEY_INDEX['bridge.peer_url']}`);
  assert.match(texts(await send(OWNER, 'ftp://x')), /یوزرنیم ربات معتبر نیست/);
  await send(OWNER, B.CANCEL);
  await press(OWNER, `Ae:global:-:${KEY_INDEX['bridge.secret']}`);
  assert.match(texts(await send(OWNER, 'short')), /۳۲ کاراکتر/);
  await send(OWNER, B.CANCEL);
  await press(OWNER, `Ae:global:-:${KEY_INDEX['founding.tier']}`);
  assert.match(texts(await send(OWNER, 'طلایی')), /این سطح وجود ندارد/);
});

test('toolbox shows API keys of approved bots only', async () => {
  await send(OWNER, '/start');
  await send(ALI, '/start');
  assert.match(texts(await send(ALI, B.TOOLBOX)), /اول رباتتان را ثبت کنید/);
  await press(ALI, 'mdA:bot');
  await send(ALI, '@ali_bot');
  await send(ALI, '10');
  await press(ALI, 'mdC:0');
  const m = await get('SELECT * FROM media');
  assert.doesNotMatch(texts(await send(ALI, B.TOOLBOX)), new RegExp(m.api_key));
  await press(OWNER, `Ama:${m.id}`);
  assert.match(texts(await send(ALI, B.TOOLBOX)), new RegExp(m.api_key));
});

// ---------------------------------------------------------------- update 2

import handleChannelPost from '../tgcloud/handlers/channel_post.js';

test('update 2: grades, slots, tolerance, neighbours, charges, view pages, fingerprints', async () => {
  const lists = { A: ['خبری'], B: ['موسیقی'] };
  assert.equal(p1.gradeOf('خبری', lists), 'A');
  assert.equal(p1.gradeOf('موسیقی', lists), 'B');
  assert.equal(p1.gradeOf('چیز دیگر', lists), 'C');
  const times = { day: '14:00', prenight: '21:00', night: '00:00', night_end: '09:00' };
  const [ds, de] = p1.slotBounds('day', '2026-12-10', times);
  assert.equal(ds, Date.UTC(2026, 11, 10, 10, 30) / 1000);
  assert.equal(de - ds, 86400);
  const [ns, ne] = p1.slotBounds('night', '2026-12-10', times);
  assert.equal(ne - ns, 9 * 3600);
  assert.equal(p1.tehranDay(ds), '2026-12-10');
  assert.equal(p1.onTime(1000 + 3600, 1000, 60), true);
  assert.equal(p1.onTime(1000 + 3601, 1000, 60), false);
  assert.equal(p1.neighborsAverage({ 8: 100, 9: 200, 10: 9999, 11: 300, 12: 400, 13: 1 }, 10, 2), 250);
  assert.equal(p1.neighborsAverage({ 10: 5 }, 10, 2), null);
  assert.equal(p1.chargeTotal(2500, 2000, 1_500_000, 1000), 3_000_000);
  assert.equal(p1.parseViews('1.2K'), 1200);
  assert.equal(p1.parseViews('3,401'), 3401);
  const html = '<div data-post="chan/5"><span class="tgme_widget_message_views">1.5K</span></div><div data-post="chan/6"><span class="tgme_widget_message_views">40</span></div><div data-post="other/7"><span class="tgme_widget_message_views">9</span></div>';
  assert.deepEqual(p1.parseChannelPage(html, 'chan'), { 5: 1500, 6: 40 });
  const a = await p1.contentFingerprint({ text: 'hello   world', photo: [{ file_unique_id: 'x' }, { file_unique_id: 'big' }] });
  const b = await p1.contentFingerprint({ caption: 'hello world', photo: [{ file_unique_id: 'big' }] });
  assert.equal(a, b);
  assert.notEqual(a, await p1.contentFingerprint({ caption: 'hello world' }));
});

function channelPage(views) {
  return Object.entries(views).map(([id, v]) => `<div data-post="alichan/${id}"><span class="tgme_widget_message_views">${v}</span></div>`).join('');
}

async function post(chat, message) {
  const m = { message_id: ++msgId, date: Math.floor(Date.now() / 1000), chat: { id: chat.id, type: 'channel', title: chat.title }, ...message };
  const mark = api.__calls.length;
  await handleChannelPost(m, { update: { update_id: ++updateId, channel_post: m } });
  return { calls: since(mark), id: m.message_id };
}

test('update 2: view ads — admin creates, publisher reserves, post is detected, views are paid', async () => {
  await setupNetwork();
  await setSetting('view.payout', 'A=1, B=0.7, C=0.4');
  await press(OWNER, 'Acn');
  await press(OWNER, 'Act:view');
  await send(OWNER, 'Shop views');
  await press(OWNER, 'Acg:A');
  await send(OWNER, '1000');
  // forwarded from a public channel → forward mode
  const fwd = { message_id: ++msgId, date: 0, from: OWNER, chat: { id: OWNER.id, type: 'private' }, text: 'ad', forward_origin: { type: 'channel', chat: ADV_CHAN, message_id: 42, date: 0 } };
  await handleMessage(fwd, { update: { update_id: ++updateId, message: fwd } });
  assert.match(texts(await press(OWNER, 'Acx:ok')), /کمپین شروع شد/);
  const camp = await get(`SELECT * FROM net_campaigns WHERE ad_type = 'view'`);
  assert.equal(camp.grade, 'A');
  assert.equal(JSON.parse(camp.meta).post.mode, 'forward');

  api.__setFetch(async () => ({ ok: true, text: async () => channelPage({ 1: 300, 2: 500 }) }));
  await send(ALI, B.ACTIVE_ADS);
  assert.match(texts(await press(ALI, 'as:view')), /Shop views/);
  const res = await press(ALI, `rs:${camp.id}`);
  assert.match(texts(res), /advchan\/42/);
  const pl = await get('SELECT * FROM placements');
  assert.equal(pl.status, 'reserved');
  assert.equal(pl.estimate, 400);

  // a different post does nothing; the forwarded ad makes it live
  await post(PUB_CHAN, { text: 'other' });
  assert.equal((await get('SELECT status FROM placements')).status, 'reserved');
  const ad = await post(PUB_CHAN, { text: 'ad', forward_origin: { type: 'channel', chat: ADV_CHAN, message_id: 42, date: 0 } });
  assert.match(texts(toChat(ad.calls, ALI.id)), /ثبت شد/);
  assert.equal((await get('SELECT status FROM placements')).status, 'live');

  // after settle_hours: neighbours' average is credited
  await run('UPDATE placements SET posted_at = posted_at - 90000');
  const pageViews = { [ad.id - 2]: 100, [ad.id - 1]: 300, [ad.id]: 99999, [ad.id + 1]: 500 };
  api.__setFetch(async () => ({ ok: true, text: async () => channelPage(pageViews) }));
  const before = await bal(ALI);
  await runJobs(createIo(), { force: true });
  const paid = await get('SELECT * FROM placements');
  assert.equal(paid.status, 'paid');
  assert.equal(paid.views, 300);
  assert.equal(paid.amount, 300_000);
  assert.equal((await bal(ALI)).main - before.main, 300_000);
  assert.equal((await get('SELECT delivered FROM net_campaigns WHERE id = :id', { id: camp.id })).delivered, 300);
  // idempotent
  await runJobs(createIo(), { force: true });
  assert.equal((await bal(ALI)).main - before.main, 300_000);
});

test('update 2: daily post — copy mode, late post fails, on-time post is paid at slot end', async () => {
  await setupNetwork();
  await setSetting('daily.payout.day', 'A=2');
  const g = (await get('SELECT * FROM media')).id;
  const now = Math.floor(Date.now() / 1000);
  const x = await network.createCampaign({
    chatId: 0, title: 'Daily shop', quota: 2, adType: 'daily', adminTgId: OWNER.id, grade: 'A',
    startsAt: now + 600, endsAt: now + 3600, meta: { slot: 'day', post: { mode: 'copy', store_chat_id: OWNER.id, store_msg_id: 5, fp: await p1.contentFingerprint({ text: 'buy now' }) } },
  });
  api.__setFetch(async () => ({ ok: true, text: async () => channelPage({ 1: 10 }) }));
  const res = await press(ALI, `rs:${x.id}`);
  assert.ok(res.some((c) => c.method === 'copyMessage' && c.params.from_chat_id === OWNER.id));
  const ad = await post(PUB_CHAN, { text: 'buy   now' });
  assert.equal((await get('SELECT status FROM placements')).status, 'live');
  // slot ended: post still there → paid, campaign progress
  await run('UPDATE net_campaigns SET ends_at = :t WHERE id = :id', { t: now - 60, id: x.id });
  api.__setFetch(async () => ({ ok: true, text: async () => channelPage({ [ad.id]: 10 }) }));
  await runJobs(createIo(), { force: true });
  const p = await get('SELECT * FROM placements');
  assert.equal(p.status, 'paid');
  assert.equal(p.amount, 2_000_000);
  assert.ok(g);
});

test('update 2: proxy — admin assigns, owner reports after the window, admin pays and the order closes', async () => {
  await send(OWNER, '/start');
  await send(SARA, '/start');
  await setSetting('proxy.payout', '0.1');
  const sara = await userOf(SARA);
  await run(`INSERT INTO media (owner_user_id, kind, title, status, declared_users) VALUES (:u, 'proxy', 'srv', 'approved', 9000)`, { u: sara.id });
  const media = await get(`SELECT * FROM media WHERE kind = 'proxy'`);
  const now = Math.floor(Date.now() / 1000);
  const x = await network.createCampaign({
    chatId: ADV_CHAN.id, username: 'advchan', title: 'Advertiser', quota: 1, adType: 'proxy', adminTgId: OWNER.id,
    startsAt: now + 60, endsAt: now + 7200, meta: { username: 'advchan', thousands: 5, hours: 2 },
  });
  const assigned = await press(OWNER, `Axa:${x.id}:${media.id}`);
  assert.match(texts(toChat(assigned, SARA.id)), /MTProxybot/, JSON.stringify(assigned));
  const pl = await get('SELECT * FROM placements');
  assert.match(toast(await press(SARA, `px:${pl.id}`)), /بعد از پایان/);
  await run('UPDATE net_campaigns SET ends_at = :t WHERE id = :id', { t: now - 10, id: x.id });
  await press(SARA, `px:${pl.id}`);
  assert.equal((await get('SELECT status FROM placements')).status, 'reported');
  const before = await bal(SARA);
  await press(OWNER, `Axf:${pl.id}:ok`);
  assert.equal((await bal(SARA)).main - before.main, 1_000_000); // 0.1 × 5 × 2
  assert.equal((await network.getCampaign(x.id)).status, 'done');
  assert.match(toast(await press(OWNER, `Axf:${pl.id}:ok`)), /قبلاً/);
});

test('update 2: uploader links for bots, and the next link is sent when a join campaign ends', async () => {
  const { camp, media } = await setupNetwork({ quota: '1' });
  const second = await network.createCampaign({ chatId: ADV_CHAN.id, username: 'advchan', title: 'Second', quota: 5, adminTgId: OWNER.id });
  await press(ALI, `lk:${camp.id}`);
  await memberUpdate(ADV_CHAN, 555, 'left', 'member', p1.linkName(media.id, camp.id));
  assert.equal((await network.getCampaign(camp.id)).status, 'done');
  const mark = api.__calls.length;
  await runJobs(createIo(), { force: true });
  const out = since(mark);
  assert.ok(out.some((c) => c.method === 'revokeChatInviteLink'));
  assert.match(texts(toChat(out, ALI.id)), new RegExp(p1.linkName(media.id, second.id)));
  // a channel cannot take an uploader (bot) link
  const up = await network.createCampaign({ chatId: ADV_CHAN.id, title: 'Up', quota: 5, adType: 'uploader', adminTgId: OWNER.id });
  assert.match(toast(await press(ALI, `lk:${up.id}`)), /ربات/);
});

test('bridge: campaign upsert from the advertiser bot, only from that bot', async () => {
  await setSetting('bridge.peer_url', 'RoshaAgencybot');
  api.__on('getChat', () => ({ id: -1009988776655, type: 'channel', title: 'Bridge Chan' }));
  const body = { id: 501, ad_type: 'member', title: 'Bridge', unit_price: 1000, quota: 10, status: 'running', username: 'bridge_chan', chat_id: 0, meta: {} };
  const text = await bridge.encode('/bridge/campaign/upsert', body, '');
  const msg = (from) => ({ message_id: 1, from, chat: { id: from.id, type: 'private' }, date: 0, text });
  await handleMessage(msg({ id: 66, is_bot: true, first_name: 'Evil', username: 'EvilBot' }), {});
  assert.ok(!(await get('SELECT * FROM net_campaigns WHERE ext_id = 501')));
  const out = await handleMessage(msg({ id: 65, is_bot: true, first_name: 'Rosha', username: 'RoshaAgencybot' }), {});
  assert.equal(out.bridge, 'upsert');
  const camp = await get('SELECT * FROM net_campaigns WHERE ext_id = 501');
  assert.equal(Number(camp.chat_id), -1009988776655);
  assert.equal(camp.status, 'running');
  assert.equal(api.__calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === 65).length, 0, 'never answers the peer');
});
