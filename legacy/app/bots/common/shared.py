"""Small pieces used by both bots."""

from __future__ import annotations

from aiogram import Bot
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_config
from app.db.models import User
from app.services import settings_service as ss
from app.services import users as user_svc


async def try_attach_referrer(session: AsyncSession, user: User, is_new: bool, start_args: str | None) -> None:
    """Deep link t.me/<bot>?start=ref_<tg_id> attaches a referrer to brand-new users."""
    if not is_new or not start_args or not start_args.startswith("ref_"):
        return
    raw = start_args[4:]
    if raw.isdigit():
        await user_svc.set_referrer(session, user, int(raw))


async def referral_text(session: AsyncSession, user: User, bot: Bot, percent_key: str) -> str:
    me = await bot.me()
    count = await user_svc.count_referrals(session, user)
    percent = await ss.get(session, percent_key)
    link = f"https://t.me/{me.username}?start=ref_{user.tg_id}"
    return (
        "👥 <b>زیرمجموعه‌گیری</b>\n\n"
        f"لینک اختصاصی شما:\n{link}\n\n"
        f"تعداد زیرمجموعه‌ها: {count:,}\n"
        f"پورسانت شما: {percent}٪"
    )


def support_text() -> str:
    username = get_config().support_username.lstrip("@")
    if not username:
        return "✉️ پشتیبانی به‌زودی فعال می‌شه."
    return f"✉️ برای ارتباط با پشتیبانی پیام بدید به: @{username}"


def help_text(role: str) -> str:
    if role == "advertiser":
        return (
            "🧑‍🏫 <b>راهنما</b>\n\n"
            "۱. کیف پولت رو با USDT شارژ کن.\n"
            "۲. از «ثبت سفارش جدید» نوع تبلیغ و تعداد رو انتخاب کن.\n"
            "۳. بعد از تایید ادمین، تبلیغ اجرا می‌شه و گزارشش رو زنده می‌بینی."
        )
    return (
        "🧑‍🏫 <b>راهنما</b>\n\n"
        "۱. از «رسانه‌های من» کانال، ربات یا سرور پروکسی‌ات رو ثبت کن.\n"
        "۲. بعد از تایید، تبلیغ‌ها خودکار روی رسانه‌ات اجرا می‌شن.\n"
        "۳. درآمدت رو از «امور مالی» ببین و برداشت کن."
    )
