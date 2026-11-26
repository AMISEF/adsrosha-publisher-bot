"""Ad types supported by the platform."""

from dataclasses import dataclass


@dataclass(frozen=True)
class AdType:
    code: str
    label: str
    unit: str  # what one priced unit means


AD_TYPES: dict[str, AdType] = {
    t.code: t
    for t in (
        AdType("member", "ممبری", "هر عضو"),
        AdType("view", "ویویی", "هر ۱۰۰۰ بازدید"),
        AdType("bot_start", "رباتی", "هر استارت"),
        AdType("timed_post", "پست زمان‌دار", "هر پست"),
        AdType("tg_ads", "تلگرام ادز", "هر سفارش"),
        AdType("proxy", "پروکسی", "هر روز"),
    )
}

MEDIA_TYPES: dict[str, str] = {
    "bot": "ربات",
    "channel": "کانال",
    "proxy": "سرور پروکسی",
}
