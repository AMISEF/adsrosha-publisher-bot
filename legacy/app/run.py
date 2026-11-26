"""Start the bot: python -m app.run"""

from __future__ import annotations

import asyncio
import logging

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.fsm.storage.base import DefaultKeyBuilder
from aiogram.fsm.storage.redis import RedisStorage

from app.bots.admin.router import make_admin_router
from app.bots.common.middlewares import DbSessionMiddleware, MenuResetMiddleware, UserMiddleware
from app.bots.common.wallet_handlers import make_common_router, make_wallet_router
from app.bots.panel import main_kb, make_router, wallet_kb
from app.config import get_config
from app.db.session import init_schema, make_engine, make_sessionmaker
from app.role import ROLE


async def main() -> None:
    cfg = get_config()
    logging.basicConfig(level=cfg.log_level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    if not cfg.bot_token:
        raise SystemExit("BOT_TOKEN در فایل .env خالی است")

    engine = make_engine(cfg.database_url)
    sessionmaker = make_sessionmaker(engine)
    await init_schema(engine, sessionmaker)

    bot = Bot(cfg.bot_token, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
    storage = RedisStorage.from_url(cfg.redis_url, key_builder=DefaultKeyBuilder(with_bot_id=True))
    dp = Dispatcher(storage=storage)

    dp.update.outer_middleware(DbSessionMiddleware(sessionmaker))
    dp.update.outer_middleware(UserMiddleware(ROLE))
    dp.message.outer_middleware(MenuResetMiddleware())

    dp.include_router(make_common_router(main_kb))
    dp.include_router(make_admin_router())
    dp.include_router(make_wallet_router(main_kb, wallet_kb))
    dp.include_router(make_router())

    logging.getLogger(__name__).info("starting %s bot", ROLE)
    try:
        await bot.delete_webhook(drop_pending_updates=False)
        await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types())
    finally:
        await storage.close()
        await bot.session.close()
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
