"""Posting money movements to the database. The only code allowed to change balances."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ledger_rules import SYSTEM_ACCOUNTS, USER_ACCOUNT_KINDS, Leg, apply_legs, validate_legs
from app.db.models import Account, LedgerEntry, LedgerTx


class DuplicateTransaction(Exception):
    """The same operation was already recorded (e.g. a double-tapped confirm button)."""

    def __init__(self, tx: LedgerTx):
        super().__init__("این تراکنش قبلاً ثبت شده")
        self.tx = tx


async def ensure_system_accounts(session: AsyncSession) -> None:
    for code, (_, allow_negative) in SYSTEM_ACCOUNTS.items():
        await session.execute(
            pg_insert(Account)
            .values(owner_user_id=None, kind="system", code=code, balance=0, allow_negative=allow_negative)
            .on_conflict_do_nothing(index_elements=[Account.code])
        )


async def ensure_user_accounts(session: AsyncSession, user_id: int) -> None:
    for kind in USER_ACCOUNT_KINDS:
        await session.execute(
            pg_insert(Account)
            .values(owner_user_id=user_id, kind=kind, balance=0, allow_negative=False)
            .on_conflict_do_nothing(constraint="uq_account_owner_kind")
        )


async def user_account(session: AsyncSession, user_id: int, kind: str) -> Account:
    result = await session.execute(select(Account).where(Account.owner_user_id == user_id, Account.kind == kind))
    return result.scalar_one()


async def system_account(session: AsyncSession, code: str) -> Account:
    result = await session.execute(select(Account).where(Account.code == code))
    return result.scalar_one()


async def post(
    session: AsyncSession,
    *,
    kind: str,
    legs: list[Leg],
    idempotency_key: str,
    description: str = "",
    created_by_user_id: int | None = None,
    meta: dict[str, Any] | None = None,
) -> LedgerTx:
    """Record a balanced transaction and update balances atomically.

    Raises DuplicateTransaction if the idempotency key was already used,
    InsufficientFunds if a non-negative account would go below zero.
    The caller commits (or rolls back) the session.
    """
    validate_legs(legs)

    existing = (
        await session.execute(select(LedgerTx).where(LedgerTx.idempotency_key == idempotency_key))
    ).scalar_one_or_none()
    if existing is not None:
        raise DuplicateTransaction(existing)

    # Lock rows in a fixed order to avoid deadlocks between concurrent transfers.
    # populate_existing forces fresh balances from the locked rows, not values cached earlier in this session.
    ids = sorted(leg.account_id for leg in legs)
    rows = (
        await session.execute(
            select(Account)
            .where(Account.id.in_(ids))
            .order_by(Account.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars().all()
    accounts = {a.id: a for a in rows}
    new_balances = apply_legs({a.id: (a.balance, a.allow_negative) for a in rows}, legs)

    tx = LedgerTx(
        kind=kind,
        idempotency_key=idempotency_key,
        description=description,
        created_by_user_id=created_by_user_id,
        meta=meta or {},
    )
    session.add(tx)
    await session.flush()
    for leg in legs:
        session.add(LedgerEntry(tx_id=tx.id, account_id=leg.account_id, amount=leg.amount))
        accounts[leg.account_id].balance = new_balances[leg.account_id]
    await session.flush()
    return tx
