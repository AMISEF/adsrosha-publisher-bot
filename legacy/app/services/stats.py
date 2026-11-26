from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ledger_rules import USER_LOCKED, USER_MAIN, USER_PENDING
from app.db.models import Account, User


async def overview(session: AsyncSession) -> dict[str, int]:
    def count(*where):
        stmt = select(func.count()).select_from(User)
        return stmt.where(*where) if where else stmt

    result = {
        "users": (await session.execute(count())).scalar_one(),
        "banned": (await session.execute(count(User.is_banned.is_(True)))).scalar_one(),
    }
    for kind in (USER_MAIN, USER_PENDING, USER_LOCKED):
        result[f"balance_{kind}"] = (
            await session.execute(
                select(func.coalesce(func.sum(Account.balance), 0)).where(
                    Account.kind == kind, Account.owner_user_id.is_not(None)
                )
            )
        ).scalar_one()
    for code in ("platform:revenue", "platform:charity"):
        result[code] = (
            await session.execute(select(Account.balance).where(Account.code == code))
        ).scalar_one_or_none() or 0
    return result
