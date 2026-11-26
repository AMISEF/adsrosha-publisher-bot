"""Normalize Persian/Arabic digits and separators typed by users."""

_TRANSLATION = str.maketrans(
    {
        **{p: str(i) for i, p in enumerate("۰۱۲۳۴۵۶۷۸۹")},
        **{a: str(i) for i, a in enumerate("٠١٢٣٤٥٦٧٨٩")},
        "٫": ".",  # Persian decimal separator
        "٬": "",  # Persian thousands separator
        "،": ",",  # Persian comma (used as list separator)
        "‏": "",  # RTL mark
        "‎": "",  # LTR mark
    }
)


def normalize(text: str) -> str:
    """Convert Persian/Arabic digits to ASCII and clean invisible marks."""
    return text.translate(_TRANSLATION).strip()


def parse_int(text: str) -> int:
    """Parse an integer typed by a user (Persian digits allowed)."""
    cleaned = normalize(text).replace(",", "").replace(" ", "")
    if not cleaned or not cleaned.lstrip("-").isdigit():
        raise ValueError("عدد صحیح معتبر نیست")
    return int(cleaned)
