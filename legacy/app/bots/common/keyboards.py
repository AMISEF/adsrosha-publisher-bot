from aiogram.types import KeyboardButton, KeyboardButtonRequestUsers, ReplyKeyboardMarkup

from app.bots.common import texts as t


def reply_kb(rows: list[list[str]]) -> ReplyKeyboardMarkup:
    return ReplyKeyboardMarkup(
        keyboard=[[KeyboardButton(text=label) for label in row] for row in rows],
        resize_keyboard=True,
    )


def back_kb() -> ReplyKeyboardMarkup:
    return reply_kb([[t.BACK]])


def pick_user_kb() -> ReplyKeyboardMarkup:
    """Back button plus a native 'choose a user' button, like the screenshots."""
    return ReplyKeyboardMarkup(
        keyboard=[
            [
                KeyboardButton(
                    text=t.PICK_USER,
                    request_users=KeyboardButtonRequestUsers(request_id=1, user_is_bot=False, max_quantity=1),
                )
            ],
            [KeyboardButton(text=t.BACK)],
        ],
        resize_keyboard=True,
    )
