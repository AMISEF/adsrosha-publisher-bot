"""Every configurable value on the platform, with its type, scope and default.

Settings resolve in three layers: a campaign's own value, then its ad type's
value, then the global value, then the built-in default below. Nothing here is
a business decision baked into code: the admin sets all of it from the panel.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

from app.core.adtypes import AD_TYPES, MEDIA_TYPES
from app.core.digits import normalize
from app.core.money import MoneyError, format_usdt, parse_usdt
from app.role import ROLE

GLOBAL = "global"
ADTYPE = "adtype"
CAMPAIGN = "campaign"
ALL_SCOPES = frozenset({GLOBAL, ADTYPE, CAMPAIGN})
GLOBAL_ONLY = frozenset({GLOBAL})

SCOPE_LABELS = {
    CAMPAIGN: "همین کمپین",
    ADTYPE: "نوع تبلیغ",
    GLOBAL: "تنظیمات کل",
    "default": "پیش‌فرض سیستم",
}


class SettingError(ValueError):
    pass


@dataclass(frozen=True)
class SettingDef:
    key: str
    label: str
    help: str
    type: str  # bool | int | usdt | percent | enum | int_list | str_list | tier_map | tier_usdt_map
    default: Any
    scopes: frozenset[str] = ALL_SCOPES
    applies_to: frozenset[str] | None = None  # ad types; None = all
    required: bool = False
    choices: tuple[tuple[str, str], ...] = ()
    for_bot: str | None = None  # advertiser | publisher | None (both)

    def applies(self, ad_type: str | None) -> bool:
        return ad_type is None or self.applies_to is None or ad_type in self.applies_to


_ALL_ADS = frozenset(AD_TYPES)

ADV = "advertiser"
PUB = "publisher"

# Admin panel buttons refer to settings by position: add new settings at the END.
ALL_DEFS: tuple[SettingDef, ...] = (
    # ---- Platform-wide only ----
    SettingDef("network.tron.enabled", "شبکه TRON فعال", "واریز و برداشت روی شبکه TRON (TRC20)", "bool", True, GLOBAL_ONLY),
    SettingDef("network.bep20.enabled", "شبکه BEP20 فعال", "واریز و برداشت روی شبکه BNB Smart Chain (BEP20)", "bool", True, GLOBAL_ONLY),
    SettingDef("deposit.min.tron", "حداقل شارژ TRON", "کمترین مبلغ واریز قابل قبول روی TRON", "usdt", 0, GLOBAL_ONLY, required=True),
    SettingDef("deposit.min.bep20", "حداقل شارژ BEP20", "کمترین مبلغ واریز قابل قبول روی BEP20", "usdt", 0, GLOBAL_ONLY, required=True),
    SettingDef("withdraw.min.tron", "حداقل برداشت TRON", "کمترین مبلغ قابل برداشت روی TRON", "usdt", 0, GLOBAL_ONLY, required=True),
    SettingDef("withdraw.min.bep20", "حداقل برداشت BEP20", "کمترین مبلغ قابل برداشت روی BEP20", "usdt", 0, GLOBAL_ONLY, required=True),
    SettingDef("withdraw.fee.tron", "کارمزد برداشت TRON", "مبلغی که از هر برداشت روی TRON کسر می‌شه", "usdt", 0, GLOBAL_ONLY, required=True),
    SettingDef("withdraw.fee.bep20", "کارمزد برداشت BEP20", "مبلغی که از هر برداشت روی BEP20 کسر می‌شه", "usdt", 0, GLOBAL_ONLY, required=True),
    SettingDef("withdraw.auto.max_per_request", "سقف برداشت خودکار هر درخواست", "بالاتر از این مبلغ، برداشت می‌ره برای تایید دستی. ۰ یعنی همه دستی", "usdt", 0, GLOBAL_ONLY),
    SettingDef("withdraw.auto.max_daily", "سقف برداشت خودکار روزانه", "مجموع برداشت خودکار در ۲۴ ساعت. ۰ یعنی همه دستی", "usdt", 0, GLOBAL_ONLY),
    SettingDef("referral.percent", "درصد معرف", "درصدی از خرید یا درآمد زیرمجموعه که به معرف می‌رسه (از سهم پلتفرم)", "percent", "0", GLOBAL_ONLY),
    SettingDef("publisher.tiers", "سطح‌های نمایش‌دهنده", "اسم سطح‌ها به ترتیب از پایین به بالا", "str_list", ["تازه‌کار", "معمولی", "سینیور"], GLOBAL_ONLY, for_bot=PUB),
    SettingDef("ads.categories", "دسته‌بندی‌ها", "دسته‌هایی که رسانه‌ها و کمپین‌ها انتخاب می‌کنن", "str_list", ["عمومی", "سرگرمی", "آموزشی", "خبری", "فروشگاهی", "فناوری", "مالی و کریپتو"], GLOBAL_ONLY),
    SettingDef("ads.banned_categories", "دسته‌های ممنوع", "تبلیغ در این موضوع‌ها پذیرفته نمی‌شه", "str_list", [], GLOBAL_ONLY),
    # ---- Per ad type, overridable per campaign ----
    SettingDef("price.per_unit", "قیمت فروش هر واحد", "مبلغی که تبلیغ‌دهنده برای هر واحد می‌پردازه", "usdt", 0, required=True, for_bot=ADV),
    SettingDef("publisher.rate", "نرخ پرداخت هر سطح", "مبلغی که برای هر واحد به نمایش‌دهنده هر سطح پرداخت می‌شه", "tier_usdt_map", {}, required=True, for_bot=PUB),
    SettingDef("publisher.allowed_tiers", "سطح‌های مجاز", "فقط این سطح‌ها این تبلیغ رو می‌گیرن. خالی یعنی همه", "str_list", [], for_bot=PUB),
    SettingDef("hold.days", "دوره نگهداری درآمد (روز)", "درآمد نمایش‌دهنده این مدت در انتظار می‌مونه. ۰ یعنی خاموش", "int", 0, applies_to=frozenset({"member", "bot_start"}), for_bot=PUB),
    SettingDef("recheck.enabled", "چک مجدد عضویت", "بررسی دوباره عضویت بعد از جوین", "bool", False, applies_to=frozenset({"member"}), for_bot=PUB),
    SettingDef("recheck.hours", "زمان‌های چک مجدد (ساعت)", "چند ساعت بعد از جوین، عضویت دوباره چک بشه", "int_list", [24, 72], applies_to=frozenset({"member"}), for_bot=PUB),
    SettingDef("guarantee.enabled", "ضمانت ریزش", "جبران خودکار عضوهایی که لفت می‌دن", "bool", False, applies_to=frozenset({"member"}), for_bot=ADV),
    SettingDef("guarantee.days", "مدت ضمانت ریزش (روز)", "تا این مدت بعد از جوین، لفت جبران می‌شه", "int", 0, applies_to=frozenset({"member"}), for_bot=ADV),
    SettingDef("leave.penalty", "جریمه هر لفت", "مبلغی که برای هر لفت از نمایش‌دهنده کسر می‌شه", "usdt", 0, applies_to=frozenset({"member"}), for_bot=PUB),
    SettingDef("speed.per_hour", "سقف نتیجه در ساعت", "۰ یعنی بدون محدودیت", "int", 0),
    SettingDef("speed.per_day", "سقف نتیجه در روز", "۰ یعنی بدون محدودیت", "int", 0),
    SettingDef("targeting.categories", "دسته‌های هدف", "فقط رسانه‌های این دسته‌ها. خالی یعنی همه", "str_list", [], for_bot=ADV),
    SettingDef("targeting.media_types", "نوع رسانه هدف", "از بین: " + "، ".join(f"{v} ({k})" for k, v in MEDIA_TYPES.items()) + ". خالی یعنی همه", "str_list", [], for_bot=ADV),
    SettingDef("bot_start.verify_method", "روش تایید رباتی", "چطور استارت ربات تبلیغ‌دهنده تایید بشه", "enum", "both", applies_to=frozenset({"bot_start"}), choices=(("callback", "کالبک"), ("token", "توکن"), ("both", "هر دو"))),
    SettingDef("timed_post.hours", "مدت ماندن پست (ساعت)", "پست بعد از این مدت خودکار حذف می‌شه", "int", 24, applies_to=frozenset({"timed_post"})),
    SettingDef("timed_post.pin", "پین پست", "پست در کانال پین بشه یا نه", "bool", False, applies_to=frozenset({"timed_post"})),
)

# Each bot only shows the settings that belong to it.
REGISTRY: tuple[SettingDef, ...] = tuple(d for d in ALL_DEFS if d.for_bot in (None, ROLE))

BY_KEY: dict[str, SettingDef] = {d.key: d for d in REGISTRY}
assert len({d.key for d in ALL_DEFS}) == len(ALL_DEFS), "duplicate setting key"


def get_def(key: str) -> SettingDef:
    try:
        return BY_KEY[key]
    except KeyError as exc:
        raise SettingError(f"تنظیم ناشناخته: {key}") from exc


def keys_for_scope(scope: str, ad_type: str | None = None) -> list[SettingDef]:
    """Settings that can be set at a scope (and are relevant to the ad type)."""
    return [d for d in REGISTRY if scope in d.scopes and (scope == GLOBAL or d.applies(ad_type))]


# ---------------------------------------------------------------- parsing

_TRUE = {"1", "on", "true", "yes", "روشن", "بله", "اره", "آره", "فعال"}
_FALSE = {"0", "off", "false", "no", "خاموش", "خیر", "نه", "غیرفعال"}
_EMPTY = {"", "-", "خالی", "هیچ", "none"}


def _split(text: str) -> list[str]:
    return [p.strip() for p in normalize(text).split(",") if p.strip()]


def _percent(text: str) -> str:
    try:
        value = Decimal(normalize(text).replace("%", "").replace("٪", "").strip())
    except InvalidOperation as exc:
        raise SettingError("درصد معتبر نیست") from exc
    if not value.is_finite() or value < 0 or value > 100:
        raise SettingError("درصد باید بین ۰ تا ۱۰۰ باشه")
    return str(value.normalize()) if value != value.to_integral() else str(int(value))


def parse_value(defn: SettingDef, raw: str, *, tiers: list[str] | None = None) -> Any:
    """Turn admin-typed text into the stored value for a setting."""
    text = normalize(raw)
    t = defn.type
    if t == "bool":
        low = text.lower()
        if low in _TRUE:
            return True
        if low in _FALSE:
            return False
        raise SettingError("بنویس «روشن» یا «خاموش»")
    if t == "int":
        if not text.isdigit():
            raise SettingError("یک عدد صحیح و مثبت بفرست")
        return int(text)
    if t == "usdt":
        try:
            return parse_usdt(text)
        except MoneyError as exc:
            raise SettingError(str(exc)) from exc
    if t == "percent":
        return _percent(text)
    if t == "enum":
        for value, label in defn.choices:
            if text.lower() == value or text == label:
                return value
        raise SettingError("یکی از این‌ها رو بنویس: " + "، ".join(label for _, label in defn.choices))
    if t == "int_list":
        if text.lower() in _EMPTY:
            return []
        parts = _split(text)
        if not all(p.isdigit() for p in parts):
            raise SettingError("فقط عدد صحیح، جدا شده با ویرگول")
        return sorted({int(p) for p in parts})
    if t == "str_list":
        if text.lower() in _EMPTY:
            return []
        seen: list[str] = []
        for p in _split(text):
            if p not in seen:
                seen.append(p)
        if defn.key == "targeting.media_types":
            bad = [p for p in seen if p not in MEDIA_TYPES]
            if bad:
                raise SettingError("نوع رسانه نامعتبر: " + "، ".join(bad) + ". مجاز: " + "، ".join(MEDIA_TYPES))
        if defn.key == "publisher.allowed_tiers" and tiers is not None:
            bad = [p for p in seen if p not in tiers]
            if bad:
                raise SettingError("سطح ناشناخته: " + "، ".join(bad))
        return seen
    if t == "tier_map":
        if text.lower() in _EMPTY:
            return {}
        result: dict[str, str] = {}
        for part in _split(text):
            if "=" not in part:
                raise SettingError("هر مورد باید به شکل نام=درصد باشه")
            name, pct = (s.strip() for s in part.split("=", 1))
            if tiers is not None and name not in tiers:
                raise SettingError(f"سطح ناشناخته: {name}. سطح‌های فعلی: " + "، ".join(tiers))
            result[name] = _percent(pct)
        return result
    if t == "tier_usdt_map":
        if text.lower() in _EMPTY:
            return {}
        amounts: dict[str, int] = {}
        for part in _split(text):
            if "=" not in part:
                raise SettingError("هر مورد باید به شکل نام=مبلغ باشه")
            name, amount = (s.strip() for s in part.split("=", 1))
            if tiers is not None and name not in tiers:
                raise SettingError(f"سطح ناشناخته: {name}. سطح‌های فعلی: " + "، ".join(tiers))
            try:
                amounts[name] = parse_usdt(amount)
            except MoneyError as exc:
                raise SettingError(f"{name}: {exc}") from exc
        return amounts
    raise SettingError(f"نوع تنظیم پشتیبانی نمی‌شه: {t}")


def format_value(defn: SettingDef, value: Any) -> str:
    t = defn.type
    if t == "bool":
        return "روشن" if value else "خاموش"
    if t == "usdt":
        return format_usdt(int(value))
    if t == "percent":
        return f"{value}٪"
    if t == "enum":
        return dict(defn.choices).get(value, str(value))
    if t in ("int_list", "str_list"):
        return "، ".join(str(v) for v in value) if value else "خالی"
    if t == "tier_map":
        return "، ".join(f"{k}={v}٪" for k, v in value.items()) if value else "تنظیم نشده"
    if t == "tier_usdt_map":
        return "، ".join(f"{k}={format_usdt(v, with_unit=False)}" for k, v in value.items()) if value else "تنظیم نشده"
    return str(value)


def is_unset(defn: SettingDef, value: Any) -> bool:
    """A required setting still at an empty/zero value."""
    return defn.required and value in (0, {}, [], "", None)


FORMAT_HINTS = {
    "bool": "بنویس «روشن» یا «خاموش».",
    "int": "یک عدد صحیح بفرست. مثال: 7",
    "usdt": "مبلغ به تتر. مثال: 0.015",
    "percent": "درصد بین ۰ تا ۱۰۰. مثال: 60",
    "int_list": "عددها با ویرگول. مثال: 24, 72, 168 (برای خالی: خالی)",
    "str_list": "مقادیر با ویرگول. مثال: سرگرمی, آموزشی (برای خالی: خالی)",
    "tier_map": "برای هر سطح نام=درصد. مثال: تازه‌کار=50, معمولی=60, سینیور=70",
    "tier_usdt_map": "برای هر سطح نام=مبلغ به تتر. مثال: تازه‌کار=0.008, معمولی=0.01, سینیور=0.012",
}


def format_hint(defn: SettingDef) -> str:
    if defn.type == "enum":
        return "یکی از این‌ها: " + "، ".join(label for _, label in defn.choices)
    return FORMAT_HINTS.get(defn.type, "")


# ---------------------------------------------------------------- resolving

MISSING = object()


def resolve(
    defn: SettingDef,
    *,
    global_value: Any = MISSING,
    adtype_value: Any = MISSING,
    campaign_value: Any = MISSING,
) -> tuple[Any, str]:
    """Pick the most specific value that is set. Returns (value, source)."""
    for value, source in (
        (campaign_value, CAMPAIGN),
        (adtype_value, ADTYPE),
        (global_value, GLOBAL),
    ):
        if value is not MISSING and source in defn.scopes:
            return value, source
    return defn.default, "default"
