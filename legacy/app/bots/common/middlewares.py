from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from aiogram import BaseMiddleware
from aiogram.types import Message, TelegramObject, Update, User as TgUser
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.bots.common import texts as t
from app.services.users import upsert_user

Handler = Callable[[TelegramObject, dict[str, Any]], Awaitable[Any]]


class DbSessionMiddleware(BaseMiddleware):
    """Opens one database session per Telegram update."""

    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession]):
        self.sessionmaker = sessionmaker

    async def __call__(self, handler: Handler, event: TelegramObject, data: dict[str, Any]) -> Any:
        async with self.sessionmaker() as session:
            data["session"] = session
            return await handler(event, data)


class UserMiddleware(BaseMiddleware):
    """Registers the user on first contact and blocks banned users."""

    def __init__(self, role: str):
        self.role = role

    async def __call__(self, handler: Handler, event: TelegramObject, data: dict[str, Any]) -> Any:
        tg_user: TgUser | None = data.get("event_from_user")
        if tg_user is None or tg_user.is_bot:
            return await handler(event, data)
        session: AsyncSession = data["session"]
        user, is_new = await upsert_user(
            session,
            tg_id=tg_user.id,
            username=tg_user.username,
            first_name=tg_user.full_name or "",
            role=self.role,
        )
        if user.is_banned:
            # Registered as an update-level middleware, so the event is the Update itself.
            if isinstance(event, Update) and event.message is not None:
                await event.message.answer(t.BANNED)
            elif isinstance(event, Update) and event.callback_query is not None:
                await event.callback_query.answer(t.BANNED, show_alert=True)
            return None
        data["user"] = user
        data["user_is_new"] = is_new
        return await handler(event, data)


class MenuResetMiddleware(BaseMiddleware):
    """Tapping a menu button cancels any half-finished form (transfer, settings edit...)."""

    async def __call__(self, handler: Handler, event: TelegramObject, data: dict[str, Any]) -> Any:
        if isinstance(event, Message) and event.text in t.ALL_MENU_BUTTONS:
            state = data.get("state")
            if state is not None and await state.get_state() is not None:
                await state.clear()
        return await handler(event, data)

