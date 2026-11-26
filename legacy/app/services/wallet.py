from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ledger_rules import USER_MAIN, transfer_legs
from app.db.models import Account, AuditLog, LedgerEntry, LedgerTx, User
from app.services import ledger


async def balances(session: AsyncSession, user: User) -> dict[str, int]:
    rows = (await session.execute(select(Account).where(Account.owner_user_id == user.id))).scalars().all()
    return {a.kind: a.balance for a in rows}


async def _run(session: AsyncSession, coro, idempotency_key: str) -> LedgerTx:
    try:
        tx = await coro
        await session.commit()
        return tx
    except IntegrityError:
        # Two identical requests raced; the other one won.
        await session.rollback()
        existing = (
            await session.execute(select(LedgerTx).where(LedgerTx.idempotency_key == idempotency_key))
        ).scalar_one_or_none()
        if existing is not None:
            raise ledger.DuplicateTransaction(existing) from None
        raise
    except Exception:
        await session.rollback()
        raise


async def transfer(session: AsyncSession, sender: User, recipient: User, amount: int, idempotency_key: str) -> LedgerTx:
    src = await ledger.user_account(session, sender.id, USER_MAIN)
    dst = await ledger.user_account(session, recipient.id, USER_MAIN)
    return await _run(
        session,
        ledger.post(
            session,
            kind="transfer",
            legs=transfer_legs(src.id, dst.id, amount),
            idempotency_key=idempotency_key,
            description=f"انتقال از {sender.tg_id} به {recipient.tg_id}",
            created_by_user_id=sender.id,
        ),
        idempotency_key,
    )


async def donate(session: AsyncSession, user: User, amount: int, idempotency_key: str) -> LedgerTx:
    src = await ledger.user_account(session, user.id, USER_MAIN)
    charity = await ledger.system_account(session, "platform:charity")
    return await _run(
        session,
        ledger.post(
            session,
            kind="charity",
            legs=transfer_legs(src.id, charity.id, amount),
            idempotency_key=idempotency_key,
            description=f"خیریه از {user.tg_id}",
            created_by_user_id=user.id,
        ),
        idempotency_key,
    )


async def admin_adjust(
    session: AsyncSession, *, admin_tg_id: int, user: User, amount: int, reason: str, idempotency_key: str
) -> LedgerTx:
    """Positive amount credits the user, negative debits. Always logged with a reason."""
    target = await ledger.user_account(session, user.id, USER_MAIN)
    adjustments = await ledger.system_account(session, "platform:adjustments")
    legs = transfer_legs(adjustments.id, target.id, amount) if amount > 0 else transfer_legs(target.id, adjustments.id, -amount)

    async def _do() -> LedgerTx:
        tx = await ledger.post(
            session,
            kind="admin_adjust",
            legs=legs,
            idempotency_key=idempotency_key,
            description=reason,
            meta={"admin_tg_id": admin_tg_id},
        )
        session.add(
            AuditLog(
                actor_tg_id=admin_tg_id,
                action="balance_adjust",
                target=f"user:{user.tg_id}",
                after={"amount": amount, "tx_id": tx.id},
                reason=reason,
            )
        )
        return tx

    return await _run(session, _do(), idempotency_key)


async def history(session: AsyncSession, user: User, limit: int = 10) -> list[tuple[LedgerTx, int, str]]:
    """Latest transactions touching the user's accounts: (tx, amount, account kind)."""
    rows = (
        await session.execute(
            select(LedgerTx, LedgerEntry.amount, Account.kind)
            .join(LedgerEntry, LedgerEntry.tx_id == LedgerTx.id)
            .join(Account, Account.id == LedgerEntry.account_id)
            .where(Account.owner_user_id == user.id)
            .order_by(LedgerTx.id.desc())
            .limit(limit)
        )
    ).all()
    return [(tx, amount, kind) for tx, amount, kind in rows]
