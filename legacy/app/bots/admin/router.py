"""Admin panel inside Telegram: settings at three levels, balance adjustments, stats.

Available in both bots via /admin, only for IDs listed in ADMIN_IDS.
"""

from __future__ import annotations

import html
import uuid

from aiogram import F, Router
from aiogram.filters import Command
from aiogram.filters.callback_data import CallbackData
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message
from sqlalchemy.ext.asyncio import AsyncSession

from app.bots.common.filters import IsAdmin
from app.core import settings_registry as sr
from app.core.adtypes import AD_TYPES
from app.core.digits import parse_int
from app.core.ledger_rules import InsufficientFunds
from app.core.money import MoneyError, format_usdt, parse_usdt
from app.services import settings_service as ss
from app.services import stats as stats_svc
from app.services import users as user_svc
from app.services import wallet
from app.services.ledger import DuplicateTransaction

_KEY_INDEX = {d.key: i for i, d in enumerate(sr.REGISTRY)}


class AdminMenu(CallbackData, prefix="am"):
    action: str  # home | adtypes | campaign | adjust | stats


class ScopeCb(CallbackData, prefix="sc"):
    scope: str
    sid: str


class KeyCb(CallbackData, prefix="sk"):
    scope: str
    sid: str
    k: int


class KeyAct(CallbackData, prefix="sa"):
    act: str  # edit | clear
    scope: str
    sid: str
    k: int


class AdjustConfirm(CallbackData, prefix="aj"):
    ok: bool


class AdminSet(StatesGroup):
    value = State()


class AdminCampaign(StatesGroup):
    campaign_id = State()


class AdminAdjust(StatesGroup):
    user = State()
    amount = State()
    reason = State()
    confirm = State()


def _btn(text: str, cb: CallbackData) -> InlineKeyboardButton:
    return InlineKeyboardButton(text=text, callback_data=cb.pack())


def _home_kb() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [_btn("⚙️ تنظیمات کل پلتفرم", ScopeCb(scope=sr.GLOBAL, sid="-"))],
            [_btn("📦 تنظیمات هر نوع تبلیغ", AdminMenu(action="adtypes"))],
            [_btn("🎯 تنظیمات یک کمپین", AdminMenu(action="campaign"))],
            [_btn("💰 اصلاح موجودی کاربر", AdminMenu(action="adjust"))],
            [_btn("📊 آمار", AdminMenu(action="stats"))],
        ]
    )


HOME_TEXT = "🛠 <b>پنل مدیریت</b>\nیک بخش را انتخاب کنید:"


def _scope_args(scope: str, sid: str) -> dict:
    if scope == sr.ADTYPE:
        return {"ad_type": sid}
    if scope == sr.CAMPAIGN:
        return {"campaign_id": int(sid)}
    return {}


async def _scope_title(session: AsyncSession, scope: str, sid: str) -> str:
    if scope == sr.GLOBAL:
        return "⚙️ <b>تنظیمات کل پلتفرم</b>\nاین مقادیر پیش‌فرض همه نوع تبلیغ‌ها و کمپین‌هاست."
    if scope == sr.ADTYPE:
        return f"📦 <b>تنظیمات نوع تبلیغ: {AD_TYPES[sid].label}</b>\nبرای همه کمپین‌های این نوع اعمال می‌شه."
    campaign = await ss.get_campaign(session, int(sid))
    label = AD_TYPES[campaign.ad_type].label if campaign else "?"
    return f"🎯 <b>تنظیمات کمپین #{sid} ({label})</b>\nفقط برای همین کمپین اعمال می‌شه."


async def render_scope(session: AsyncSession, scope: str, sid: str) -> tuple[str, InlineKeyboardMarkup]:
    items = await ss.effective_all(session, scope, **_scope_args(scope, sid))
    rows = []
    for e in items:
        mark = "⚠️ " if e.unset else ""
        inherited = "" if e.own_value_set else " ↩︎"
        text = f"{mark}{e.defn.label}: {e.display}{inherited}"
        if len(text) > 60:
            text = text[:57] + "…"
        rows.append([_btn(text, KeyCb(scope=scope, sid=sid, k=_KEY_INDEX[e.defn.key]))])
    back = AdminMenu(action="adtypes") if scope == sr.ADTYPE else AdminMenu(action="home")
    rows.append([_btn("🔙 بازگشت", back)])
    title = await _scope_title(session, scope, sid)
    legend = "\n\n↩︎ یعنی مقدار از سطح بالاتر آمده.\n⚠️ یعنی تنظیم ضروری هنوز مقدار نگرفته."
    return title + legend, InlineKeyboardMarkup(inline_keyboard=rows)


async def render_key(session: AsyncSession, scope: str, sid: str, k: int) -> tuple[str, InlineKeyboardMarkup]:
    defn = sr.REGISTRY[k]
    items = await ss.effective_all(session, scope, **_scope_args(scope, sid))
    e = next(i for i in items if i.defn.key == defn.key)
    text = (
        f"<b>{defn.label}</b>\n{defn.help}\n\n"
        f"مقدار فعلی: <b>{html.escape(e.display)}</b>\n"
        f"منبع: {sr.SCOPE_LABELS[e.source]}"
    )
    rows = [[_btn("✏️ تغییر", KeyAct(act="edit", scope=scope, sid=sid, k=k))]]
    if e.own_value_set:
        label = "↩️ حذف مقدار این سطح" if scope != sr.GLOBAL else "↩️ برگشت به پیش‌فرض سیستم"
        rows.append([_btn(label, KeyAct(act="clear", scope=scope, sid=sid, k=k))])
    rows.append([_btn("🔙 بازگشت", ScopeCb(scope=scope, sid=sid))])
    return text, InlineKeyboardMarkup(inline_keyboard=rows)


def make_admin_router() -> Router:
    router = Router(name="admin")
    router.message.filter(IsAdmin())
    router.callback_query.filter(IsAdmin())

    @router.message(Command("admin"))
    async def admin_home(message: Message, state: FSMContext) -> None:
        await state.clear()
        await message.answer(HOME_TEXT, reply_markup=_home_kb())

    @router.callback_query(AdminMenu.filter(F.action == "home"))
    async def cb_home(call: CallbackQuery, state: FSMContext) -> None:
        await state.clear()
        await call.message.edit_text(HOME_TEXT, reply_markup=_home_kb())

    # ---------------- settings

    @router.callback_query(AdminMenu.filter(F.action == "adtypes"))
    async def cb_adtypes(call: CallbackQuery) -> None:
        rows = [[_btn(a.label, ScopeCb(scope=sr.ADTYPE, sid=code))] for code, a in AD_TYPES.items()]
        rows.append([_btn("🔙 بازگشت", AdminMenu(action="home"))])
        await call.message.edit_text(
            "📦 نوع تبلیغ را انتخاب کنید:", reply_markup=InlineKeyboardMarkup(inline_keyboard=rows)
        )

    @router.callback_query(ScopeCb.filter())
    async def cb_scope(call: CallbackQuery, callback_data: ScopeCb, session: AsyncSession, state: FSMContext) -> None:
        await state.clear()
        text, kb = await render_scope(session, callback_data.scope, callback_data.sid)
        await call.message.edit_text(text, reply_markup=kb)

    @router.callback_query(KeyCb.filter())
    async def cb_key(call: CallbackQuery, callback_data: KeyCb, session: AsyncSession) -> None:
        text, kb = await render_key(session, callback_data.scope, callback_data.sid, callback_data.k)
        await call.message.edit_text(text, reply_markup=kb)

    @router.callback_query(KeyAct.filter(F.act == "edit"))
    async def cb_edit(call: CallbackQuery, callback_data: KeyAct, state: FSMContext) -> None:
        defn = sr.REGISTRY[callback_data.k]
        await state.set_state(AdminSet.value)
        await state.update_data(scope=callback_data.scope, sid=callback_data.sid, k=callback_data.k)
        await call.message.answer(
            f"مقدار جدید «{defn.label}» را بفرستید.\n{sr.format_hint(defn)}\n\nبرای لغو: /cancel"
        )
        await call.answer()

    @router.message(AdminSet.value)
    async def set_value(message: Message, state: FSMContext, session: AsyncSession) -> None:
        data = await state.get_data()
        defn = sr.REGISTRY[data["k"]]
        sid = None if data["scope"] == sr.GLOBAL else data["sid"]
        try:
            await ss.set_value(
                session, scope=data["scope"], scope_id=sid, key=defn.key, raw=message.text or "",
                actor_tg_id=message.from_user.id,
            )
        except sr.SettingError as exc:
            await message.answer(f"❌ {exc}\nدوباره بفرستید یا /cancel")
            return
        await state.clear()
        text, kb = await render_key(session, data["scope"], data["sid"], data["k"])
        await message.answer("✅ ذخیره شد.\n\n" + text, reply_markup=kb)

    @router.callback_query(KeyAct.filter(F.act == "clear"))
    async def cb_clear(call: CallbackQuery, callback_data: KeyAct, session: AsyncSession) -> None:
        defn = sr.REGISTRY[callback_data.k]
        sid = None if callback_data.scope == sr.GLOBAL else callback_data.sid
        await ss.clear_value(session, scope=callback_data.scope, scope_id=sid, key=defn.key, actor_tg_id=call.from_user.id)
        await call.answer("حذف شد؛ مقدار سطح بالاتر اعمال می‌شه.")
        text, kb = await render_key(session, callback_data.scope, callback_data.sid, callback_data.k)
        await call.message.edit_text(text, reply_markup=kb)

    @router.callback_query(AdminMenu.filter(F.action == "campaign"))
    async def cb_campaign(call: CallbackQuery, state: FSMContext) -> None:
        await state.set_state(AdminCampaign.campaign_id)
        await call.message.answer("شماره کمپین را بفرستید:\nبرای لغو: /cancel")
        await call.answer()

    @router.message(AdminCampaign.campaign_id)
    async def campaign_id(message: Message, state: FSMContext, session: AsyncSession) -> None:
        try:
            cid = parse_int(message.text or "")
        except ValueError:
            await message.answer("شماره معتبر نیست.")
            return
        if await ss.get_campaign(session, cid) is None:
            await message.answer("کمپین پیدا نشد. شماره را بررسی کنید یا /cancel")
            return
        await state.clear()
        text, kb = await render_scope(session, sr.CAMPAIGN, str(cid))
        await message.answer(text, reply_markup=kb)

    # ---------------- balance adjustment

    @router.callback_query(AdminMenu.filter(F.action == "adjust"))
    async def cb_adjust(call: CallbackQuery, state: FSMContext) -> None:
        await state.set_state(AdminAdjust.user)
        await call.message.answer("آیدی عددی کاربر را بفرستید:\nبرای لغو: /cancel")
        await call.answer()

    @router.message(AdminAdjust.user)
    async def adjust_user(message: Message, state: FSMContext, session: AsyncSession) -> None:
        try:
            tg_id = parse_int(message.text or "")
        except ValueError:
            await message.answer("آیدی معتبر نیست.")
            return
        target = await user_svc.get_by_tg_id(session, tg_id)
        if target is None:
            await message.answer("کاربر پیدا نشد.")
            return
        bal = await wallet.balances(session, target)
        await state.update_data(tg_id=tg_id)
        await state.set_state(AdminAdjust.amount)
        await message.answer(
            f"کاربر: {html.escape(target.first_name)} ({tg_id})\nموجودی: {format_usdt(bal.get('main', 0))}\n\n"
            "مبلغ را بفرستید. مثبت برای افزایش، منفی برای کاهش. مثال: 5 یا -2.5"
        )

    @router.message(AdminAdjust.amount)
    async def adjust_amount(message: Message, state: FSMContext) -> None:
        try:
            amount = parse_usdt(message.text or "", allow_negative=True, allow_zero=False)
        except MoneyError as exc:
            await message.answer(f"{exc}")
            return
        await state.update_data(amount=amount)
        await state.set_state(AdminAdjust.reason)
        await message.answer("دلیل این اصلاح را بنویسید (در لاگ ثبت می‌شه):")

    @router.message(AdminAdjust.reason)
    async def adjust_reason(message: Message, state: FSMContext) -> None:
        reason = (message.text or "").strip()
        if len(reason) < 3:
            await message.answer("دلیل را کامل‌تر بنویسید.")
            return
        data = await state.update_data(reason=reason, idem=f"adjust:{uuid.uuid4().hex}")
        await state.set_state(AdminAdjust.confirm)
        sign = "افزایش" if data["amount"] > 0 else "کاهش"
        await message.answer(
            f"{sign} {format_usdt(abs(data['amount']))} برای کاربر {data['tg_id']}\nدلیل: {html.escape(reason)}\n\nتایید می‌کنید؟",
            reply_markup=InlineKeyboardMarkup(
                inline_keyboard=[[_btn("✅ تایید", AdjustConfirm(ok=True)), _btn("❌ لغو", AdjustConfirm(ok=False))]]
            ),
        )

    @router.callback_query(AdjustConfirm.filter(), AdminAdjust.confirm)
    async def adjust_confirm(call: CallbackQuery, callback_data: AdjustConfirm, state: FSMContext, session: AsyncSession) -> None:
        data = await state.get_data()
        await state.clear()
        if not callback_data.ok:
            await call.message.edit_text("❌ لغو شد.")
            return
        target = await user_svc.get_by_tg_id(session, data["tg_id"])
        try:
            await wallet.admin_adjust(
                session, admin_tg_id=call.from_user.id, user=target, amount=data["amount"],
                reason=data["reason"], idempotency_key=data["idem"],
            )
        except InsufficientFunds:
            await call.message.edit_text("❌ موجودی کاربر برای این کاهش کافی نیست.")
            return
        except DuplicateTransaction:
            await call.answer("قبلاً ثبت شده.", show_alert=True)
            return
        bal = await wallet.balances(session, target)
        await call.message.edit_text(f"✅ انجام شد. موجودی جدید کاربر: {format_usdt(bal.get('main', 0))}")

    # ---------------- stats

    @router.callback_query(AdminMenu.filter(F.action == "stats"))
    async def cb_stats(call: CallbackQuery, session: AsyncSession) -> None:
        s = await stats_svc.overview(session)
        text = (
            "📊 <b>آمار</b>\n\n"
            f"کاربران: {s['users']:,}\n"
            f"مسدود: {s['banned']:,}\n\n"
            f"مجموع موجودی قابل استفاده کاربران: {format_usdt(s['balance_main'])}\n"
            f"مجموع در انتظار: {format_usdt(s['balance_pending'])}\n"
            f"مجموع رزرو کمپین‌ها: {format_usdt(s['balance_locked'])}\n"
            f"درآمد پلتفرم: {format_usdt(s['platform:revenue'])}\n"
            f"صندوق خیریه: {format_usdt(s['platform:charity'])}"
        )
        await call.message.edit_text(
            text, reply_markup=InlineKeyboardMarkup(inline_keyboard=[[_btn("🔙 بازگشت", AdminMenu(action="home"))]])
        )

    return router
