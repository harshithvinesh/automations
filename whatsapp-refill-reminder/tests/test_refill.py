from datetime import date

from app.bot import inr
from app.refill import doses_per_day, plan


def test_dose_patterns():
    assert doses_per_day("1-0-0") == 1
    assert doses_per_day("1-0-1") == 2
    assert doses_per_day("1-1-1") == 3
    assert doses_per_day("1/2-0-1") == 1.5
    assert doses_per_day("SOS") is None
    assert doses_per_day("as directed") is None
    assert doses_per_day("0-0-0") is None
    assert doses_per_day("") is None


def test_guide_examples():
    # From the guide: dispensed 11 Dec, 30 days -> last dose 9 Jan, reminder 6 Jan.
    assert plan(date(2026, 12, 11), 30) == (date(2027, 1, 9), date(2027, 1, 6))
    # 90 tablets of Amlodipine, 1 a day -> 10 Mar, reminder 7 Mar.
    assert plan(date(2026, 12, 11), 90) == (date(2027, 3, 10), date(2027, 3, 7))


def test_early_refill_keeps_leftover_days():
    # Reordered on 6 Jan while tablets last until 9 Jan: new supply starts 10 Jan.
    assert plan(date(2027, 1, 6), 30, carry_from=date(2027, 1, 9)) == (date(2027, 2, 8), date(2027, 2, 5))
    # Stock already ran out: start from today.
    assert plan(date(2027, 1, 20), 30, carry_from=date(2027, 1, 9)) == (date(2027, 2, 18), date(2027, 2, 15))


def test_short_supply_is_never_reminded_before_dispensing():
    assert plan(date(2026, 12, 18), 2) == (date(2026, 12, 19), date(2026, 12, 18))


def test_rupees():
    assert inr(900) == "₹900"
    assert inr(1284) == "₹1,284"
    assert inr(135000) == "₹1,35,000"
    assert inr(12345678) == "₹1,23,45,678"
