"""USDT amounts are stored as integers in micro-units (1 USDT = 1_000_000).

Integers avoid floating-point rounding errors in financial records.
"""

from decimal import ROUND_DOWN, Decimal, InvalidOperation

from app.core.digits import normalize

MICRO = 1_000_000
DECIMALS = 6


class MoneyError(ValueError):
    pass


def parse_usdt(text: str, *, allow_negative: bool = False, allow_zero: bool = True) -> int:
    """Parse a user-typed USDT amount into micro-units."""
    cleaned = normalize(str(text)).replace(" ", "")
    for suffix in ("usdt", "USDT", "تتر"):
        cleaned = cleaned.replace(suffix, "")
    # A single comma with no dot is treated as a decimal separator ("0,5").
    if "," in cleaned and "." not in cleaned and cleaned.count(",") == 1 and len(cleaned.split(",")[1]) != 3:
        cleaned = cleaned.replace(",", ".")
    else:
        cleaned = cleaned.replace(",", "")
    try:
        value = Decimal(cleaned)
    except InvalidOperation as exc:
        raise MoneyError("مبلغ معتبر نیست") from exc
    if not value.is_finite():
        raise MoneyError("مبلغ معتبر نیست")
    if value.as_tuple().exponent < -DECIMALS:  # type: ignore[operator]
        raise MoneyError("حداکثر ۶ رقم اعشار مجاز است")
    micro = int(value * MICRO)
    if micro < 0 and not allow_negative:
        raise MoneyError("مبلغ نمی‌تواند منفی باشد")
    if micro == 0 and not allow_zero:
        raise MoneyError("مبلغ باید بیشتر از صفر باشد")
    return micro


def format_usdt(micro: int, *, with_unit: bool = True) -> str:
    """Format micro-units for display, e.g. 12_500_000 -> '12.50 USDT'."""
    sign = "-" if micro < 0 else ""
    value = Decimal(abs(int(micro))) / MICRO
    whole = int(value)
    frac = f"{value - whole:.6f}"[2:].rstrip("0")
    frac = frac.ljust(2, "0")
    text = f"{sign}{whole:,}.{frac}"
    return f"{text} USDT" if with_unit else text


def percent_of(micro: int, percent: Decimal | str | int) -> int:
    """Return percent% of an amount, rounded down to the nearest micro-unit."""
    share = (Decimal(int(micro)) * Decimal(str(percent)) / Decimal(100)).quantize(
        Decimal(1), rounding=ROUND_DOWN
    )
    return int(share)
