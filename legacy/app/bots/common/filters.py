from aiogram.filters import BaseFilter
from aiogram.types import TelegramObject, User as TgUser

from app.config import get_config


class IsAdmin(BaseFilter):
    async def __call__(self, event: TelegramObject, event_from_user: TgUser | None = None) -> bool:
        return event_from_user is not None and event_from_user.id in get_config().admin_id_set
