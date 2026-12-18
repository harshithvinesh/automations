"""The whole journey from the guide, with a fake WhatsApp that records what would be sent."""
import itertools
from datetime import date

import pytest

from app import bot, db

PHONE = "919900000001"  # made-up number
ids = itertools.count()


class FakeWA:
    def __init__(self):
        self.sent = []

    def text(self, to, text):
        self.sent.append((to, text, None))

    def buttons(self, to, text, buttons):
        self.sent.append((to, text, [b[0] for b in buttons]))

    def template(self, to, name, lang, params, payloads):
        self.sent.append((to, f"template:{name}", payloads))

    @property
    def last(self):
        return self.sent[-1]


@pytest.fixture
def con():
    c = db.connect(":memory:")
    yield c
    c.close()


def text(body, phone=PHONE):
    return {"id": f"wamid.{next(ids)}", "from": phone, "type": "text", "text": {"body": body}}


def tap(button_id, phone=PHONE):
    return {"id": f"wamid.{next(ids)}", "from": phone, "type": "interactive",
            "interactive": {"type": "button_reply", "button_reply": {"id": button_id, "title": "x"}}}


def photo(phone=PHONE):
    return {"id": f"wamid.{next(ids)}", "from": phone, "type": "image", "image": {"id": "media-1"}}


RAJESH = [dict(drug="Telmisartan 40 mg", qty=30, dose="1-0-0"),
          dict(drug="Metformin 500 mg", qty=60, dose="1-0-1"),
          dict(drug="Thyroxine 50 mcg", qty=30, dose="1-0-0")]


def first_order(con, wa):
    bot.handle(con, wa, text("hi"), "Rajesh Kumar")
    assert wa.last[2] == [bot.CONSENT]
    bot.handle(con, wa, tap(bot.CONSENT))
    assert "photo" in wa.last[1]
    bot.handle(con, wa, photo())
    order = con.execute("SELECT * FROM orders WHERE status = 'pending'").fetchone()
    assert order["kind"] == "new" and order["media_id"] == "media-1"
    bot.approve(con, wa, order["id"], RAJESH, 1284, "Anil", today=date(2026, 12, 11))
    return order


def test_full_journey(con):
    wa = FakeWA()
    first_order(con, wa)
    assert "₹1,284" in wa.last[1] and "6 Jan" in wa.last[1]
    reminds = {r["remind_on"] for r in con.execute("SELECT remind_on FROM items")}
    assert reminds == {"2027-01-06"}

    # Nothing goes out before the day.
    assert bot.run_reminders(con, wa, date(2027, 1, 5)) == 0
    assert bot.run_reminders(con, wa, date(2027, 1, 6)) == 1
    to, msg, btns = wa.last
    assert to == PHONE and btns == [bot.YES, bot.LATER, bot.TALK]
    assert "Telmisartan" in msg and "Metformin" in msg and "9 Jan" in msg
    # Running the check again the same day sends nothing new.
    assert bot.run_reminders(con, wa, date(2027, 1, 6)) == 0

    bot.handle(con, wa, tap(bot.YES))
    repeat = con.execute("SELECT * FROM orders WHERE kind = 'repeat' AND status = 'pending'").fetchone()
    assert repeat
    bot.approve(con, wa, repeat["id"], RAJESH, 1284, "Anil", today=date(2027, 1, 6))
    assert "5 Feb" in wa.last[1]  # leftover tablets carried over
    assert con.execute("SELECT COUNT(*) FROM items WHERE status = 'refilled'").fetchone()[0] == 3


def test_snooze_twice_then_call(con):
    wa = FakeWA()
    first_order(con, wa)
    bot.run_reminders(con, wa, date(2027, 1, 6))
    bot.handle(con, wa, tap(bot.LATER))
    assert "2 days" in wa.last[1]
    item = con.execute("SELECT * FROM items LIMIT 1").fetchone()
    assert item["status"] == "reminder_set" and item["snoozes"] == 1
    bot.run_reminders(con, wa, date.fromisoformat(item["remind_on"]))
    bot.handle(con, wa, tap(bot.LATER))
    bot.run_reminders(con, wa, date.fromisoformat(con.execute("SELECT remind_on FROM items LIMIT 1").fetchone()[0]))
    bot.handle(con, wa, tap(bot.LATER))
    assert "call" in wa.last[1]
    assert con.execute("SELECT reason FROM flags").fetchone()[0] == "snoozed_twice"


def test_no_reply_follow_up_then_at_risk(con):
    wa = FakeWA()
    first_order(con, wa)
    bot.run_reminders(con, wa, date(2027, 1, 6))
    assert bot.run_reminders(con, wa, date(2027, 1, 8)) == 1
    assert "just checking" in wa.last[1]
    bot.run_reminders(con, wa, date(2027, 1, 10))
    assert con.execute("SELECT reason FROM flags").fetchone()[0] == "at_risk"


def test_stop_means_no_more_messages(con):
    wa = FakeWA()
    first_order(con, wa)
    bot.handle(con, wa, text("STOP"))
    n = len(wa.sent)
    assert bot.run_reminders(con, wa, date(2027, 1, 6)) == 0
    bot.handle(con, wa, text("hello"))
    assert len(wa.sent) == n


def test_health_question_goes_to_a_person(con):
    wa = FakeWA()
    first_order(con, wa)
    bot.handle(con, wa, text("I feel dizzy after the new tablet"))
    assert "cannot give medical advice" in wa.last[1]
    assert con.execute("SELECT reason FROM flags").fetchone()[0] == "health_question"


def test_no_messages_before_consent(con):
    wa = FakeWA()
    bot.handle(con, wa, photo())
    assert wa.last[2] == [bot.CONSENT]  # asks for consent instead of taking the order
    assert con.execute("SELECT COUNT(*) FROM orders").fetchone()[0] == 0


def test_duplicate_webhook_handled_once(con):
    wa = FakeWA()
    m = text("hi")
    bot.handle(con, wa, m)
    bot.handle(con, wa, m)
    assert len(wa.sent) == 1


def test_as_needed_medicine_gets_no_reminder(con):
    wa = FakeWA()
    bot.handle(con, wa, text("YES"))
    bot.handle(con, wa, photo())
    order = con.execute("SELECT id FROM orders").fetchone()[0]
    bot.approve(con, wa, order, [dict(drug="Salbutamol inhaler", qty=1, dose="SOS")], 250, "Anil")
    assert con.execute("SELECT status FROM items").fetchone()[0] == "no_reminder"
    assert "remind" not in wa.last[1]


def test_outside_24h_needs_template(con, monkeypatch):
    wa = FakeWA()
    first_order(con, wa)
    con.execute("UPDATE customers SET last_inbound_at = '2026-12-11T10:00:00+05:30'")
    monkeypatch.delenv("REMINDER_TEMPLATE", raising=False)
    assert bot.run_reminders(con, wa, date(2027, 1, 6)) == 0
    assert con.execute("SELECT reason FROM flags").fetchone()[0] == "reminder_not_sent"
    monkeypatch.setenv("REMINDER_TEMPLATE", "refill_reminder")
    assert bot.run_reminders(con, wa, date(2027, 1, 6)) == 1
    assert wa.last[1] == "template:refill_reminder"
