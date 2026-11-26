from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import User
from app.services.ledger import ensure_user_accounts

ADVERTISER = "advertiser"
PUBLISHER = "publisher"


async def upsert_user(
    session: AsyncSession, *, tg_id: int, username: str | None, first_name: str, role: str
) -> tuple[User, bool]:
    """Create the user on first contact. Returns (user, is_new). Commits."""
    stmt = (
        pg_insert(User)
        .values(
            tg_id=tg_id,
            username=username,
            first_name=first_name[:128],
            is_advertiser=role == ADVERTISER,
            is_publisher=role == PUBLISHER,
        )
        .on_conflict_do_nothing(index_elements=[User.tg_id])
        .returning(User.id)
    )
    new_id = (await session.execute(stmt)).scalar_one_or_none()
    user = (await session.execute(select(User).where(User.tg_id == tg_id))).scalar_one()
    is_new = new_id is not None

    if is_new:
        await ensure_user_accounts(session, user.id)
    else:
        now = datetime.now(timezone.utc)
        if user.username != username or user.first_name != first_name[:128]:
            user.username, user.first_name = username, first_name[:128]
        if role == ADVERTISER and not user.is_advertiser:
            user.is_advertiser = True
        if role == PUBLISHER and not user.is_publisher:
            user.is_publisher = True
        # Avoid a database write on every message.
        if user.last_seen_at is None or now - user.last_seen_at > timedelta(minutes=10):
            user.last_seen_at = now
    await session.commit()
    return user, is_new


async def get_by_tg_id(session: AsyncSession, tg_id: int) -> User | None:
    return (await session.execute(select(User).where(User.tg_id == tg_id))).scalar_one_or_none()


async def set_referrer(session: AsyncSession, user: User, referrer_tg_id: int) -> bool:
    """Attach a referrer once, only for brand-new users. Commits."""
    if user.referrer_id is not None or referrer_tg_id == user.tg_id:
        return False
    referrer = await get_by_tg_id(session, referrer_tg_id)
    if referrer is None:
        return False
    user.referrer_id = referrer.id
    await session.commit()
    return True


async def count_referrals(session: AsyncSession, user: User) -> int:
    return (await session.execute(select(func.count()).where(User.referrer_id == user.id))).scalar_one()
