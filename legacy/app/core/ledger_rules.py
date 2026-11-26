"""Pure double-entry rules. Every money movement is a set of legs that sum to zero.

Balances are never edited directly; they only change by posting legs.
"""

from __future__ import annotations

from dataclasses import dataclass

# Account kinds for users
USER_MAIN = "main"  # available balance
USER_PENDING = "pending"  # earned but held (hold period)
USER_LOCKED = "locked"  # reserved for running campaigns
USER_ACCOUNT_KINDS = (USER_MAIN, USER_PENDING, USER_LOCKED)

# System accounts (code -> (description, allow_negative))
SYSTEM_ACCOUNTS: dict[str, tuple[str, bool]] = {
    "platform:revenue": ("درآمد پلتفرم", False),
    "platform:charity": ("صندوق خیریه", False),
    "platform:adjustments": ("اصلاحات دستی ادمین", True),
    "external:tron": ("ورود و خروج پول روی TRON", True),
    "external:bep20": ("ورود و خروج پول روی BEP20", True),
}


class LedgerError(ValueError):
    pass


class InsufficientFunds(LedgerError):
    def __init__(self, account_id: int, balance: int, needed: int):
        super().__init__("موجودی کافی نیست")
        self.account_id = account_id
        self.balance = balance
        self.needed = needed


@dataclass(frozen=True)
class Leg:
    account_id: int
    amount: int  # micro-USDT, positive = credit to account, negative = debit


def validate_legs(legs: list[Leg]) -> None:
    if len(legs) < 2:
        raise LedgerError("هر تراکنش حداقل دو طرف داره")
    seen: set[int] = set()
    for leg in legs:
        if not isinstance(leg.amount, int) or isinstance(leg.amount, bool):
            raise LedgerError("مبلغ باید عدد صحیح باشه")
        if leg.amount == 0:
            raise LedgerError("طرف صفر مجاز نیست")
        if leg.account_id in seen:
            raise LedgerError("یک حساب دو بار در یک تراکنش آمده")
        seen.add(leg.account_id)
    if sum(leg.amount for leg in legs) != 0:
        raise LedgerError("جمع تراکنش صفر نیست")


def transfer_legs(from_account: int, to_account: int, amount: int) -> list[Leg]:
    if amount <= 0:
        raise LedgerError("مبلغ انتقال باید مثبت باشه")
    if from_account == to_account:
        raise LedgerError("مبدا و مقصد یکی است")
    return [Leg(from_account, -amount), Leg(to_account, amount)]


def apply_legs(balances: dict[int, tuple[int, bool]], legs: list[Leg]) -> dict[int, int]:
    """Given {account_id: (balance, allow_negative)}, return new balances or raise."""
    validate_legs(legs)
    result: dict[int, int] = {}
    for leg in legs:
        if leg.account_id not in balances:
            raise LedgerError(f"حساب {leg.account_id} پیدا نشد")
        balance, allow_negative = balances[leg.account_id]
        new = balance + leg.amount
        if new < 0 and not allow_negative:
            raise InsufficientFunds(leg.account_id, balance, -leg.amount)
        result[leg.account_id] = new
    return result
