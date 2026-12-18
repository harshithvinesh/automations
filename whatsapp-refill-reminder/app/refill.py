"""The refill math. Dates are plain `date` objects in India time."""
from datetime import date, timedelta

LEAD_DAYS = 3  # remind this many days before the last tablet


def doses_per_day(pattern: str) -> float | None:
    """'1-0-1' -> 2, '1/2-0-1' -> 1.5. Anything else ('SOS', 'as directed') -> None, so a human sets the days."""
    parts = pattern.strip().split("-")
    if len(parts) != 3:
        return None
    total = 0.0
    for p in parts:
        p = p.strip()
        if "/" in p:
            num, _, den = p.partition("/")
            if not (num.isdigit() and den.isdigit()) or int(den) == 0:
                return None
            total += int(num) / int(den)
        elif p.replace(".", "", 1).isdigit():
            total += float(p)
        else:
            return None
    return total or None


def plan(dispensed_on: date, days_supply: int, carry_from: date | None = None) -> tuple[date, date]:
    """Return (last_dose, remind_on).

    carry_from: the last dose date of the stock the customer still has (early refill).
    The new supply starts the day after it, so leftover tablets are not wasted.
    """
    start = dispensed_on
    if carry_from and carry_from >= dispensed_on:
        start = carry_from + timedelta(days=1)
    last = start + timedelta(days=days_supply - 1)
    # A supply shorter than the lead time is reminded on the day it is dispensed, never before.
    return last, max(last - timedelta(days=LEAD_DAYS), dispensed_on)
