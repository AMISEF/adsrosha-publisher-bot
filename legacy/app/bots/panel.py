"""Publisher bot: menus modeled on the reference screenshots. Ad delivery arrives in phase 1."""

from __future__ import annotations

import html
from zoneinfo import ZoneInfo

from aiogram import Bot, F, Router
from aiogram.filters import CommandObject, CommandStart
from aiogram.fsm.context import FSMContext
from aiogram.types import Message, ReplyKeyboardMarkup
from sqlalchemy.ext.asyncio import AsyncSession

from app.bots.common import texts as t
from app.bots.common.keyboards import reply_kb
from app.bots.common.shared import help_text, referral_text, support_text, try_attach_referrer
from app.core.adtypes import AD_TYPES
from app.core.money import format_usdt
from app.db.models import User
from app.services import settings_service as ss
from app.services import users as user_svc
from app.services import wallet

TEHRAN = ZoneInfo("Asia/Tehran")

TX_LABELS = {
    "transfer": "انتقال وجه",
    "charity": "خیریه",
    "admin_adjust": "اصلاح ادمین",
}


def main_kb() -> ReplyKeyboardMarkup:
    return reply_kb(
        [
            [t.PUB_AD_STATUS, t.PUB_ACTIVE_ADS],
            [t.SUPPORT, t.PUB_HISTORY, t.PUB_FINANCE],
            [t.HELP, t.PUB_SETTINGS, t.PUB_TOOLBOX],
            [t.REFERRAL, t.PUB_PROFILE],
            [t.PUB_MEDIA],
        ]
    )


def finance_kb() -> ReplyKeyboardMarkup:
    return reply_kb(
        [
            [t.TRANSFER, t.BALANCE],
            [t.PUB_DEPOSIT, t.PUB_WITHDRAW],
            [t.PUB_RATE_BOARD],
            [t.CHARITY, t.CHECK],
            [t.BACK],
        ]
    )


def ad_types_kb() -> ReplyKeyboardMarkup:
    return reply_kb([[t.PUB_BOT, t.PUB_VIEW, t.PUB_MEMBER], [t.PUB_TOP], [t.BACK]])


async def _tier(session: AsyncSession, user: User) -> str:
    tiers: list[str] = await ss.get(session, "publisher.tiers")
    return user.publisher_tier or (tiers[0] if tiers else "-")


def make_router() -> Router:
    router = Router(name="publisher")

    @router.message(CommandStart())
    async def start(
        message: Message, command: CommandObject, state: FSMContext, session: AsyncSession, user: User, user_is_new: bool
    ) -> None:
        await state.clear()
        await try_attach_referrer(session, user, user_is_new, command.args)
        await message.answer(
            f"سلام {message.from_user.first_name} 👋\nبه پنل نمایش‌دهنده خوش اومدی.",
            reply_markup=main_kb(),
        )

    @router.message(F.text.in_({t.PUB_ACTIVE_ADS, t.PUB_AD_STATUS}))
    async def ad_types(message: Message) -> None:
        await message.answer("نوع تبلیغ رو انتخاب کنید:", reply_markup=ad_types_kb())

    @router.message(F.text.in_({t.PUB_MEMBER, t.PUB_VIEW, t.PUB_BOT}))
    async def no_active(message: Message) -> None:
        await message.answer("تبلیغ فعالی وجود ندارد.")

    @router.message(F.text == t.PUB_TOP)
    async def top(message: Message) -> None:
        await message.answer("🏆 جدول نفرات برتر بعد از شروع تبلیغ‌ها فعال می‌شه.")

    @router.message(F.text == t.PUB_FINANCE)
    async def finance(message: Message) -> None:
        await message.answer("امور مالی:", reply_markup=finance_kb())

    @router.message(F.text == t.PUB_RATE_BOARD)
    async def rate_board(message: Message, session: AsyncSession, user: User) -> None:
        tiers: list[str] = await ss.get(session, "publisher.tiers")
        my_tier = await _tier(session, user)
        lines = [f"📈 <b>تابلوی نرخ‌ها</b>\nسطح شما: <b>{html.escape(my_tier)}</b>\n"]
        any_price = False
        for code, ad in AD_TYPES.items():
            rates: dict[str, int] = await ss.get(session, "publisher.rate", ad_type=code)
            if not rates:
                continue
            any_price = True
            lines.append(f"<b>{ad.label}</b> ({ad.unit})")
            for tier in tiers:
                if tier not in rates:
                    continue
                marker = " ◀️" if tier == my_tier else ""
                lines.append(f"  {html.escape(tier)}: {format_usdt(rates[tier])}{marker}")
            lines.append("")
        if not any_price:
            lines.append("نرخ‌ها هنوز اعلام نشده.")
        await message.answer("\n".join(lines))

    @router.message(F.text == t.PUB_HISTORY)
    async def history(message: Message, session: AsyncSession, user: User) -> None:
        rows = await wallet.history(session, user)
        if not rows:
            await message.answer("📑 هنوز تراکنشی ثبت نشده.")
            return
        lines = ["📑 <b>۱۰ تراکنش اخیر</b>\n"]
        for tx, amount, _kind in rows:
            sign = "➕" if amount > 0 else "➖"
            label = TX_LABELS.get(tx.kind, tx.kind)
            lines.append(f"{sign} {format_usdt(abs(amount))} · {label} · {tx.created_at.astimezone(TEHRAN):%Y-%m-%d %H:%M}")
        await message.answer("\n".join(lines))

    @router.message(F.text == t.PUB_PROFILE)
    async def profile(message: Message, session: AsyncSession, user: User) -> None:
        refs = await user_svc.count_referrals(session, user)
        await message.answer(
            "👤 <b>پروفایل</b>\n\n"
            f"آیدی عددی: <code>{user.tg_id}</code>\n"
            f"نام: {html.escape(user.first_name)}\n"
            f"سطح: {html.escape(await _tier(session, user))}\n"
            f"زیرمجموعه‌ها: {refs:,}\n"
            f"عضویت از: {user.created_at.astimezone(TEHRAN):%Y-%m-%d}"
        )

    @router.message(F.text == t.REFERRAL)
    async def referral(message: Message, session: AsyncSession, user: User, bot: Bot) -> None:
        await message.answer(await referral_text(session, user, bot, "referral.percent"))

    @router.message(F.text == t.SUPPORT)
    async def support(message: Message) -> None:
        await message.answer(support_text())

    @router.message(F.text == t.HELP)
    async def help_(message: Message) -> None:
        await message.answer(help_text("publisher"))

    @router.message(F.text.in_({t.PUB_TOOLBOX, t.PUB_SETTINGS, t.PUB_MEDIA, t.PUB_DEPOSIT, t.PUB_WITHDRAW, t.CHECK}))
    async def coming_soon(message: Message) -> None:
        await message.answer(t.COMING_SOON)

    return router


# The panel calls this keyboard by a common name.
wallet_kb = finance_kb
