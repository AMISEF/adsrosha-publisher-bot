from decimal import Decimal

import pytest

from app.core import settings_registry as sr
from app.core.digits import normalize, parse_int
from app.core.ledger_rules import InsufficientFunds, Leg, LedgerError, apply_legs, transfer_legs, validate_legs
from app.core.money import MoneyError, format_usdt, parse_usdt, percent_of
from app.role import ROLE


# ---------------- digits & money

def test_persian_digits():
    assert normalize("۱۲۳٫۵") == "123.5"
    assert parse_int("۱۲۳۴۵۶۷۸۹") == 123456789
    assert parse_int(" ٤٢ ") == 42
    with pytest.raises(ValueError):
        parse_int("abc")


@pytest.mark.parametrize(
    "text,micro",
    [("1", 1_000_000), ("0.015", 15_000), ("۲٫۵", 2_500_000), ("12.5 USDT", 12_500_000),
     ("0,5", 500_000), ("1,000", 1_000_000_000), ("0.000001", 1)],
)
def test_parse_usdt(text, micro):
    assert parse_usdt(text) == micro


def test_parse_usdt_rejects():
    with pytest.raises(MoneyError):
        parse_usdt("0.0000001")
    with pytest.raises(MoneyError):
        parse_usdt("-1")
    with pytest.raises(MoneyError):
        parse_usdt("0", allow_zero=False)
    with pytest.raises(MoneyError):
        parse_usdt("abc")
    assert parse_usdt("-3", allow_negative=True) == -3_000_000


def test_format_usdt():
    assert format_usdt(12_500_000) == "12.50 USDT"
    assert format_usdt(15_000) == "0.015 USDT"
    assert format_usdt(1_234_567_000_000) == "1,234,567.00 USDT"
    assert format_usdt(-1) == "-0.000001 USDT"
    assert format_usdt(0, with_unit=False) == "0.00"


def test_percent_of_rounds_down():
    assert percent_of(1_000_000, "60") == 600_000
    assert percent_of(15_000, "33.3") == 4_995
    assert percent_of(1, "50") == 0


# ---------------- settings

def _any(key):
    """Look up a setting from either bot, regardless of which package this is."""
    return next(x for x in sr.ALL_DEFS if x.key == key)


def test_registry_is_per_bot():
    keys = {d.key for d in sr.REGISTRY}
    assert "deposit.min.tron" in keys and "referral.percent" in keys
    if ROLE == "advertiser":
        assert "price.per_unit" in keys and "guarantee.enabled" in keys
        assert not {"publisher.rate", "publisher.tiers", "hold.days"} & keys
    else:
        assert "publisher.rate" in keys and "recheck.enabled" in keys
        assert not {"price.per_unit", "guarantee.enabled"} & keys


def test_registry_scopes():
    member_keys = {d.key for d in sr.keys_for_scope(sr.ADTYPE, "member")}
    assert "deposit.min.tron" not in member_keys
    assert "timed_post.hours" not in member_keys and "speed.per_hour" in member_keys
    view_keys = {d.key for d in sr.keys_for_scope(sr.CAMPAIGN, "view")}
    assert "recheck.enabled" not in view_keys and "guarantee.enabled" not in view_keys


def test_parse_values():
    d = _any
    assert sr.parse_value(d("recheck.enabled"), "روشن") is True
    assert sr.parse_value(d("recheck.enabled"), "خاموش") is False
    assert sr.parse_value(d("hold.days"), "۷") == 7
    assert sr.parse_value(d("price.per_unit"), "0.02") == 20_000
    assert sr.parse_value(d("referral.percent"), "12.5") == "12.5"
    assert sr.parse_value(d("referral.percent"), "۱۰٪") == "10"
    assert sr.parse_value(d("recheck.hours"), "72، 24, 24") == [24, 72]
    assert sr.parse_value(d("ads.banned_categories"), "قمار, فیشینگ, قمار") == ["قمار", "فیشینگ"]
    assert sr.parse_value(d("ads.banned_categories"), "خالی") == []
    assert sr.parse_value(d("bot_start.verify_method"), "توکن") == "token"
    tiers = ["تازه‌کار", "معمولی", "سینیور"]
    assert sr.parse_value(d("publisher.rate"), "تازه‌کار=0.008, سینیور=۰٫۰۱۲", tiers=tiers) == {"تازه‌کار": 8_000, "سینیور": 12_000}
    assert sr.format_value(d("publisher.rate"), {"تازه‌کار": 8_000}) == "تازه‌کار=0.008"


@pytest.mark.parametrize(
    "key,raw",
    [("recheck.enabled", "شاید"), ("hold.days", "-1"), ("hold.days", "۲.۵"), ("referral.percent", "120"),
     ("recheck.hours", "24, x"), ("bot_start.verify_method", "ایمیل"), ("targeting.media_types", "website"),
     ("publisher.rate", "طلایی=0.01"), ("publisher.rate", "سینیور:0.01"), ("publisher.rate", "سینیور=-1")],
)
def test_parse_rejects(key, raw):
    with pytest.raises(sr.SettingError):
        sr.parse_value(_any(key), raw, tiers=["تازه‌کار", "معمولی", "سینیور"])


def test_resolve_order():
    price = _any("price.per_unit")
    assert sr.resolve(price) == (0, "default")
    assert sr.resolve(price, global_value=5) == (5, sr.GLOBAL)
    assert sr.resolve(price, global_value=5, adtype_value=7) == (7, sr.ADTYPE)
    assert sr.resolve(price, global_value=5, adtype_value=7, campaign_value=9) == (9, sr.CAMPAIGN)
    # A global-only setting ignores lower layers even if a stray value exists.
    dep = _any("deposit.min.tron")
    assert sr.resolve(dep, global_value=3, campaign_value=1) == (3, sr.GLOBAL)


def test_format_and_unset():
    assert sr.format_value(_any("price.per_unit"), 20_000) == "0.02 USDT"
    assert sr.format_value(_any("publisher.rate"), {}) == "تنظیم نشده"
    assert sr.is_unset(_any("price.per_unit"), 0)
    assert sr.is_unset(_any("publisher.rate"), {})
    assert not sr.is_unset(_any("hold.days"), 0)


# ---------------- ledger

def test_validate_legs():
    validate_legs([Leg(1, -5), Leg(2, 5)])
    validate_legs([Leg(1, -10), Leg(2, 6), Leg(3, 4)])
    for bad in ([Leg(1, 5)], [Leg(1, -5), Leg(2, 4)], [Leg(1, 0), Leg(2, 0)], [Leg(1, -5), Leg(1, 5)]):
        with pytest.raises(LedgerError):
            validate_legs(bad)


def test_apply_legs_balances():
    balances = {1: (10, False), 2: (0, False), 3: (0, True)}
    assert apply_legs(balances, transfer_legs(1, 2, 10)) == {1: 0, 2: 10}
    with pytest.raises(InsufficientFunds):
        apply_legs(balances, transfer_legs(1, 2, 11))
    # Accounts that mirror the outside world may go negative.
    assert apply_legs(balances, transfer_legs(3, 2, 50)) == {3: -50, 2: 50}
    with pytest.raises(LedgerError):
        transfer_legs(1, 1, 5)
    with pytest.raises(LedgerError):
        transfer_legs(1, 2, 0)
