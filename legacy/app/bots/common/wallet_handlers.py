"""Wallet features shared by both bots: balance, history, transfer, charity, back/cancel."""

from __future__ import annotations

import html
import uuid
from collections.abc import Callable

from aiogram import Bot, F, Router
from aiogram.filters import Command
from aiogram.filters.callback_data import CallbackData
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message, ReplyKeyboardMarkup
from sqlalchemy.ext.asyncio import AsyncSession

from app.bots.common import texts as t
from app.bots.common.keyboards import back_kb, pick_user_kb
from app.core.digits import parse_int
from app.core.ledger_rules import USER_LOCKED, USER_MAIN, USER_PENDING, InsufficientFunds, LedgerError
from app.core.money import MoneyError, format_usdt, parse_usdt
from app.db.models import User
from app.services import users as user_svc
from app.services import wallet
from app.services.ledger import DuplicateTransaction


class TransferStates(StatesGroup):
    recipient = State()
    amount = State()
    confirm = State()


class CharityStates(StatesGroup):
    amount = State()
    confirm = State()


class WalletConfirm(CallbackData, prefix="wc"):
    op: str  # transfer | charity
    ok: bool


def _confirm_kb(op: str) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(text="✅ تایید", callback_data=WalletConfirm(op=op, ok=True).pack()),
                InlineKeyboardButton(text="❌ لغو", callback_data=WalletConfirm(op=op, ok=False).pack()),
            ]
        ]
    )


def balance_text(bal: dict[str, int]) -> str:
    return (
        "💰 <b>موجودی شما</b>\n\n"
        f"قابل استفاده: <b>{format_usdt(bal.get(USER_MAIN, 0))}</b>\n"
        f"⏳ در انتظار تایید: {format_usdt(bal.get(USER_PENDING, 0))}\n"
        f"🔒 رزرو کمپین‌ها: {format_usdt(bal.get(USER_LOCKED, 0))}"
    )


def make_common_router(main_kb: Callable[[], ReplyKeyboardMarkup]) -> Router:
    """Back / cancel. Included first so it wins over any open form."""
    router = Router(name="common")

    @router.message(Command("cancel"))
    @router.message(F.text == t.BACK)
    async def back(message: Message, state: FSMContext) -> None:
        await state.clear()
        await message.answer(t.BACK_TO_MAIN, reply_markup=main_kb())

    return router


def make_wallet_router(main_kb: Callable[[], ReplyKeyboardMarkup], wallet_kb: Callable[[], ReplyKeyboardMarkup]) -> Router:
    router = Router(name="wallet")

    # ---------------- balance

    @router.message(F.text == t.BALANCE)
    async def show_balance(message: Message, session: AsyncSession, user: User) -> None:
        await message.answer(balance_text(await wallet.balances(session, user)), reply_markup=wallet_kb())

    # ---------------- transfer

    @router.message(F.text == t.TRANSFER)
    async def transfer_start(message: Message, state: FSMContext) -> None:
        await state.set_state(TransferStates.recipient)
        await message.answer(
            "💸 <b>انتقال وجه</b>\n\nآیدی عددی کاربر مورد نظر را وارد کنید:\n"
            "همچنین می‌توانید با استفاده از کلید زیر کاربر موردنظر را انتخاب کنید.",
            reply_markup=pick_user_kb(),
        )

    @router.message(TransferStates.recipient)
    async def transfer_recipient(message: Message, state: FSMContext, session: AsyncSession, user: User) -> None:
        if message.users_shared is not None and message.users_shared.users:
            tg_id = message.users_shared.users[0].user_id
        else:
            try:
                tg_id = parse_int(message.text or "")
            except ValueError:
                await message.answer("آیدی عددی معتبر نیست. دوباره وارد کنید.\n" + t.CANCEL_HINT)
                return
        if tg_id == user.tg_id:
            await message.answer("نمی‌تونید به خودتون انتقال بدید. آیدی دیگری وارد کنید.")
            return
        recipient = await user_svc.get_by_tg_id(session, tg_id)
        if recipient is None:
            await message.answer("این کاربر هنوز عضو ربات نشده. آیدی را بررسی کنید.")
            return
        bal = await wallet.balances(session, user)
        await state.update_data(recipient_tg_id=tg_id)
        await state.set_state(TransferStates.amount)
        await message.answer(
            f"گیرنده: <b>{html.escape(recipient.first_name)}</b> ({tg_id})\n"
            f"موجودی قابل انتقال: {format_usdt(bal.get(USER_MAIN, 0))}\n\n"
            "مبلغ انتقال را به USDT وارد کنید:",
            reply_markup=back_kb(),
        )

    @router.message(TransferStates.amount)
    async def transfer_amount(message: Message, state: FSMContext, session: AsyncSession, user: User) -> None:
        try:
            amount = parse_usdt(message.text or "", allow_zero=False)
        except MoneyError as exc:
            await message.answer(f"{exc}. دوباره وارد کنید.\n" + t.CANCEL_HINT)
            return
        bal = await wallet.balances(session, user)
        if amount > bal.get(USER_MAIN, 0):
            await message.answer("موجودی کافی نیست. مبلغ کمتری وارد کنید.")
            return
        data = await state.update_data(amount=amount, idem=f"transfer:{uuid.uuid4().hex}")
        await state.set_state(TransferStates.confirm)
        await message.answer(
            f"انتقال <b>{format_usdt(amount)}</b> به کاربر {data['recipient_tg_id']}؟",
            reply_markup=_confirm_kb("transfer"),
        )

    @router.callback_query(WalletConfirm.filter(F.op == "transfer"), TransferStates.confirm)
    async def transfer_confirm(
        call: CallbackQuery, callback_data: WalletConfirm, state: FSMContext, session: AsyncSession, user: User, bot: Bot
    ) -> None:
        data = await state.get_data()
        await state.clear()
        if not callback_data.ok:
            await call.message.edit_text("❌ انتقال لغو شد.")
            await call.message.answer(t.BACK_TO_MAIN, reply_markup=main_kb())
            return
        recipient = await user_svc.get_by_tg_id(session, data["recipient_tg_id"])
        try:
            await wallet.transfer(session, user, recipient, data["amount"], data["idem"])
        except InsufficientFunds:
            await call.message.edit_text("❌ موجودی کافی نیست. انتقال انجام نشد.")
            return
        except DuplicateTransaction:
            await call.answer("این انتقال قبلاً انجام شده.", show_alert=True)
            return
        except LedgerError as exc:
            await call.message.edit_text(f"❌ {exc}")
            return
        await call.message.edit_text(f"✅ {format_usdt(data['amount'])} به کاربر {recipient.tg_id} منتقل شد.")
        await call.message.answer(t.BACK_TO_MAIN, reply_markup=main_kb())
        try:
            await bot.send_message(
                recipient.tg_id,
                f"💸 {format_usdt(data['amount'])} از طرف کاربر {user.tg_id} به کیف پول شما واریز شد.",
            )
        except Exception:  # recipient may not have started this bot
            pass

    # ---------------- charity

    @router.message(F.text == t.CHARITY)
    async def charity_start(message: Message, state: FSMContext, session: AsyncSession, user: User) -> None:
        bal = await wallet.balances(session, user)
        await state.set_state(CharityStates.amount)
        await message.answer(
            "🕌 <b>خیریه</b>\n\nمبلغی که می‌خواهید به صندوق خیریه اهدا کنید را به USDT وارد کنید.\n"
            f"موجودی قابل استفاده: {format_usdt(bal.get(USER_MAIN, 0))}",
            reply_markup=back_kb(),
        )

    @router.message(CharityStates.amount)
    async def charity_amount(message: Message, state: FSMContext, session: AsyncSession, user: User) -> None:
        try:
            amount = parse_usdt(message.text or "", allow_zero=False)
        except MoneyError as exc:
            await message.answer(f"{exc}. دوباره وارد کنید.\n" + t.CANCEL_HINT)
            return
        if amount > (await wallet.balances(session, user)).get(USER_MAIN, 0):
            await message.answer("موجودی کافی نیست. مبلغ کمتری وارد کنید.")
            return
        await state.update_data(amount=amount, idem=f"charity:{uuid.uuid4().hex}")
        await state.set_state(CharityStates.confirm)
        await message.answer(f"اهدای <b>{format_usdt(amount)}</b> به خیریه؟", reply_markup=_confirm_kb("charity"))

    @router.callback_query(WalletConfirm.filter(F.op == "charity"), CharityStates.confirm)
    async def charity_confirm(
        call: CallbackQuery, callback_data: WalletConfirm, state: FSMContext, session: AsyncSession, user: User
    ) -> None:
        data = await state.get_data()
        await state.clear()
        if not callback_data.ok:
            await call.message.edit_text("❌ لغو شد.")
            await call.message.answer(t.BACK_TO_MAIN, reply_markup=main_kb())
            return
        try:
            await wallet.donate(session, user, data["amount"], data["idem"])
        except InsufficientFunds:
            await call.message.edit_text("❌ موجودی کافی نیست.")
            return
        except DuplicateTransaction:
            await call.answer("قبلاً ثبت شده.", show_alert=True)
            return
        await call.message.edit_text(f"✅ {format_usdt(data['amount'])} به خیریه اهدا شد. ممنون از شما 🤍")
        await call.message.answer(t.BACK_TO_MAIN, reply_markup=main_kb())

    # Registered last: a confirm button pressed after its form expired.
    @router.callback_query(WalletConfirm.filter())
    async def stale_confirm(call: CallbackQuery) -> None:
        await call.answer("این درخواست منقضی شده. دوباره شروع کنید.", show_alert=True)

    return router

