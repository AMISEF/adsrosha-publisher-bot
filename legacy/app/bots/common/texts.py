"""Button labels and shared messages. (Phase 3 moves these into the admin panel.)"""

BACK = "🔙 برگشت"
CANCEL_HINT = "برای لغو: /cancel یا دکمه «برگشت»"
COMING_SOON = "🚧 این بخش در فاز بعدی فعال می‌شه."
BACK_TO_MAIN = "به پنل کاربری بازگشتیم:"
BANNED = "⛔️ حساب شما مسدود شده. برای پیگیری با پشتیبانی در تماس باشید."

# Wallet (shared by both bots)
BALANCE = "💰 موجودی"
TRANSFER = "💸 انتقال وجه"
CHARITY = "🕌 خیریه"
CHECK = "📝 چک"
PICK_USER = "👤 انتخاب کاربر"

# Advertiser bot
ADV_NEW_ORDER = "➕ ثبت سفارش جدید"
ADV_MY_ORDERS = "📋 سفارش‌های من"
ADV_WALLET = "👛 کیف پول"
ADV_PRICES = "💲 تعرفه‌ها"
ADV_REPORTS = "📊 گزارش‌ها"
ADV_MY_CHANNELS = "📢 کانال‌های من"
ADV_DEPOSIT = "💵 شارژ کیف پول"

# Publisher bot
PUB_ACTIVE_ADS = "🟢 تبلیغ‌های فعال"
PUB_AD_STATUS = "📊 اعلام وضعیت تبلیغ"
PUB_FINANCE = "💳 امور مالی"
PUB_HISTORY = "📑 سوابق"
PUB_TOOLBOX = "🛠 جعبه ابزار"
PUB_SETTINGS = "⚙️ تنظیمات"
PUB_PROFILE = "👤 پروفایل"
PUB_MEDIA = "📡 رسانه‌های من"
PUB_DEPOSIT = "💵 واریز وجه"
PUB_WITHDRAW = "🏧 برداشت وجه"
PUB_RATE_BOARD = "📈 تابلوی نرخ‌ها"
PUB_MEMBER = "👥 ممبری"
PUB_VIEW = "👁 ویویی"
PUB_BOT = "🤖 رباتی"
PUB_TOP = "🏆 نفرات برتر"

# Shared
SUPPORT = "✉️ پشتیبانی"
HELP = "🧑‍🏫 راهنما"
REFERRAL = "👥 زیرمجموعه‌گیری"

ALL_MENU_BUTTONS = frozenset(
    v for k, v in dict(globals()).items() if k.isupper() and isinstance(v, str) and k not in {
        "CANCEL_HINT", "COMING_SOON", "BACK_TO_MAIN", "BANNED", "PICK_USER"
    }
)
