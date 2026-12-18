"""What the bot does with each WhatsApp message, the pharmacist's decisions, and the daily reminder check."""
import logging
import os
import re
import sqlite3
from datetime import date, datetime, timedelta

from . import refill
from .db import IST, flag, log, now

STORE = os.environ.get("STORE_NAME", "Sharma Medicos")
YES, LATER, TALK, CONSENT = "REFILL_YES", "REFILL_LATER", "REFILL_TALK", "CONSENT_YES"
REMINDER_BUTTONS = [(YES, "Yes, send"), (LATER, "In 2 days"), (TALK, "Talk to pharmacist")]
MAX_SNOOZES = 2
ACTIVE = ("reminder_set", "reminder_sent", "escalated", "at_risk")
# Any of these words means a health question: a person answers it, never the bot.
HEALTH = re.compile(r"\b(pain|side.?effects?|allerg\w*|dizz\w*|emergency|doctor|vomit\w*|breath\w*|chest|"
                    r"fever|bleed\w*|rash|swell\w*|faint\w*|dard|chakkar|ulti|bukhar)\b", re.I)

CONSENT_TEXT = (f"Hi, thanks for contacting {STORE}. May we send your order updates and refill reminders here? "
                "We only keep your name, number, medicines and dates. Reply STOP any time to stop.")
HEALTH_TEXT = ("Thank you. We have passed this to our pharmacist, who will reply or call you shortly. "
               "We cannot give medical advice here. If it is urgent, please contact a doctor or call 112.")
log_ = logging.getLogger("refill")


def today_ist() -> date:
    return datetime.now(IST).date()


def fmt(d: date | str) -> str:
    d = date.fromisoformat(d) if isinstance(d, str) else d
    return f"{d.day} {d.strftime('%b')}"


def inr(n: int) -> str:
    """Indian digit grouping: 135000 -> 1,35,000."""
    s = str(n)
    if len(s) <= 3:
        return "₹" + s
    head, tail = s[:-3], s[-3:]
    groups = []
    while len(head) > 2:
        groups.insert(0, head[-2:])
        head = head[:-2]
    return "₹" + ",".join(([head] if head else []) + groups + [tail])


def get_customer(con, phone: str, name: str | None = None, inbound: bool = False) -> sqlite3.Row:
    con.execute("INSERT INTO customers (phone, name) VALUES (?, ?) ON CONFLICT(phone) DO NOTHING", (phone, name))
    if name:
        con.execute("UPDATE customers SET name = COALESCE(name, ?) WHERE phone = ?", (name, phone))
    if inbound:
        con.execute("UPDATE customers SET last_inbound_at = ? WHERE phone = ?", (now(), phone))
    return con.execute("SELECT * FROM customers WHERE phone = ?", (phone,)).fetchone()


def in_window(c: sqlite3.Row) -> bool:
    """WhatsApp only allows free-form messages within 24 hours of the customer's last message."""
    if not c["last_inbound_at"]:
        return False
    return datetime.now(IST) - datetime.fromisoformat(c["last_inbound_at"]) < timedelta(hours=24)


def say(con, wa, c, text: str, buttons=None) -> bool:
    """Send a free-form message if WhatsApp allows it; otherwise ask the store to call. Returns True if sent."""
    if c["opted_out"]:
        return False
    if not in_window(c):
        flag(con, c["id"], "call_customer", f"Could not message (more than 24 h since they wrote): {text[:120]}")
        return False
    try:
        wa.buttons(c["phone"], text, buttons) if buttons else wa.text(c["phone"], text)
        return True
    except Exception as e:  # network or API error: never lose the message silently
        log_.exception("send failed")
        flag(con, c["id"], "send_failed", f"{e}: {text[:120]}")
        return False


def handle(con, wa, msg: dict, name: str | None = None) -> None:
    """One incoming WhatsApp message (as in the webhook's value.messages[])."""
    try:
        con.execute("INSERT INTO seen_messages (id) VALUES (?)", (msg["id"],))
    except sqlite3.IntegrityError:
        return  # already handled: WhatsApp sent it twice
    c = get_customer(con, msg["from"], name, inbound=True)
    kind = msg.get("type")
    text = (msg.get("text") or {}).get("body", "").strip()
    reply = None
    if kind == "interactive":
        reply = (msg["interactive"].get("button_reply") or {}).get("id")
    elif kind == "button":
        reply = msg["button"].get("payload")
    word = text.upper()

    if word == "STOP":
        con.execute("UPDATE customers SET opted_out = 1 WHERE id = ?", (c["id"],))
        log(con, c["id"], "opted_out")
        wa.text(c["phone"], f"Done. {STORE} will not message you again. Reply START if you change your mind.")
        return
    if c["opted_out"]:
        if word == "START":
            con.execute("UPDATE customers SET opted_out = 0, consent_at = ? WHERE id = ?", (now(), c["id"]))
            log(con, c["id"], "consented", "START")
            wa.text(c["phone"], "Welcome back. Reminders are on again.")
        return
    if text and HEALTH.search(text):
        flag(con, c["id"], "health_question", text)
        log(con, c["id"], "escalated", "health question")
        say(con, wa, c, HEALTH_TEXT)
        return
    if not c["consent_at"]:
        if word in ("YES", "HAAN") or reply == CONSENT:
            con.execute("UPDATE customers SET consent_at = ? WHERE id = ?", (now(), c["id"]))
            log(con, c["id"], "consented")
            say(con, wa, c, "Thank you. Please send a clear photo of your prescription.")
        else:
            say(con, wa, c, CONSENT_TEXT, [(CONSENT, "Yes, I agree")])
        return
    if kind == "image":
        con.execute("INSERT INTO orders (customer_id, kind, media_id, created_at) VALUES (?, 'new', ?, ?)",
                    (c["id"], msg["image"]["id"], now()))
        log(con, c["id"], "rx_received")
        say(con, wa, c, "Got your prescription. Our pharmacist will check it and message you with the total.")
    elif reply == YES:
        reorder(con, wa, c)
    elif reply == LATER:
        snooze(con, wa, c)
    elif reply == TALK:
        flag(con, c["id"], "talk_to_pharmacist")
        say(con, wa, c, "Our pharmacist will call you shortly.")
    else:
        say(con, wa, c, "To order, send a photo of your prescription. To stop messages, reply STOP.")


def reorder(con, wa, c) -> None:
    n = con.execute(f"UPDATE items SET status = 'reorder' WHERE customer_id = ? AND status IN {ACTIVE}",
                    (c["id"],)).rowcount
    con.execute("INSERT INTO orders (customer_id, kind, created_at) VALUES (?, 'repeat', ?)", (c["id"], now()))
    log(con, c["id"], "reorder_tapped", f"{n} items")
    say(con, wa, c, "Thanks. Our pharmacist will check your repeat order and send you the total shortly.")


def snooze(con, wa, c) -> None:
    items = con.execute("SELECT * FROM items WHERE customer_id = ? AND status = 'reminder_sent'", (c["id"],)).fetchall()
    if items and max(i["snoozes"] for i in items) >= MAX_SNOOZES:
        con.execute("UPDATE items SET status = 'escalated' WHERE customer_id = ? AND status = 'reminder_sent'", (c["id"],))
        flag(con, c["id"], "snoozed_twice")
        say(con, wa, c, "No problem. Our pharmacist will give you a call.")
        return
    later = (today_ist() + timedelta(days=2)).isoformat()
    con.execute("UPDATE items SET status = 'reminder_set', remind_on = ?, snoozes = snoozes + 1, sent_on = NULL, "
                "followed_up = 0 WHERE customer_id = ? AND status = 'reminder_sent'", (later, c["id"]))
    log(con, c["id"], "snoozed")
    say(con, wa, c, "No problem. We will remind you again in 2 days.")


def approve(con, wa, order_id: int, rows: list[dict], amount: int, pharmacist: str, today: date | None = None) -> None:
    """Pharmacist approved an order. rows: [{drug, qty, dose ('1-0-1'), days (optional override)}]."""
    today = today or today_ist()
    order = con.execute("SELECT * FROM orders WHERE id = ? AND status = 'pending'", (order_id,)).fetchone()
    if not order:
        raise ValueError("This order is not waiting for approval.")
    c = con.execute("SELECT * FROM customers WHERE id = ?", (order["customer_id"],)).fetchone()
    lines, reminders = [], []
    for r in rows:
        drug, qty = r["drug"].strip(), int(r["qty"])
        per = refill.doses_per_day(r.get("dose") or "")
        days = int(r["days"]) if r.get("days") else (int(qty // per) if per else None)
        old = con.execute("SELECT * FROM items WHERE customer_id = ? AND lower(drug) = lower(?) AND status IN "
                          "('reorder', 'reminder_set', 'reminder_sent', 'escalated', 'at_risk') "
                          "ORDER BY last_dose DESC LIMIT 1", (c["id"], drug)).fetchone()
        last = remind = None
        if days:
            carry = date.fromisoformat(old["last_dose"]) if old and old["last_dose"] else None
            last, remind = refill.plan(today, days, carry)
            reminders.append(remind)
        if old:
            con.execute("UPDATE items SET status = 'refilled' WHERE id = ?", (old["id"],))
        con.execute("INSERT INTO items (customer_id, order_id, drug, qty, dose, days_supply, dispensed_on, last_dose, "
                    "remind_on, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (c["id"], order_id, drug, qty, r.get("dose"), days, today.isoformat(),
                     last and last.isoformat(), remind and remind.isoformat(),
                     "reminder_set" if days else "no_reminder"))
        lines.append(f"• {drug} × {qty}")
    # Anything left from the last order that the pharmacist did not dispense again (for example the doctor stopped it).
    con.execute("UPDATE items SET status = 'stopped' WHERE customer_id = ? AND status = 'reorder'", (c["id"],))
    con.execute("UPDATE orders SET status = 'approved', amount_rupees = ?, verified_by = ?, verified_at = ? WHERE id = ?",
                (amount, pharmacist, now(), order_id))
    log(con, c["id"], "verified", f"order {order_id} by {pharmacist}")
    text = f"Verified by {pharmacist}, our pharmacist.\n\n" + "\n".join(lines) + f"\n\nYour order total is {inr(amount)}."
    if reminders:
        text += f" We will remind you before they run out, around {fmt(min(reminders))}."
    say(con, wa, c, text)


def reject(con, wa, order_id: int, pharmacist: str, reason: str = "") -> None:
    order = con.execute("SELECT * FROM orders WHERE id = ? AND status = 'pending'", (order_id,)).fetchone()
    if not order:
        raise ValueError("This order is not waiting for approval.")
    c = con.execute("SELECT * FROM customers WHERE id = ?", (order["customer_id"],)).fetchone()
    con.execute("UPDATE orders SET status = 'rejected', verified_by = ?, verified_at = ? WHERE id = ?",
                (pharmacist, now(), order_id))
    con.execute("UPDATE items SET status = 'reminder_set' WHERE customer_id = ? AND status = 'reorder'", (c["id"],))
    flag(con, c["id"], "call_customer", f"Order {order_id} rejected by {pharmacist}. {reason}".strip())
    say(con, wa, c, f"{pharmacist}, our pharmacist, needs to check something with you and will call you shortly.")


def _remind(con, wa, c, items, follow_up: bool) -> bool:
    drugs = ", ".join(i["drug"] for i in items)
    first = c["name"].split()[0] if c["name"] else "there"
    runs_out = fmt(min(i["last_dose"] for i in items))
    if follow_up:
        text = f"Hi {first}, just checking: your medicines ({drugs}) run out around {runs_out}. Shall we send them?"
    else:
        text = f"Hi {first}, your medicines ({drugs}) will run out around {runs_out}. Shall we send the same order again?"
    if in_window(c):
        return say(con, wa, c, text, REMINDER_BUTTONS)
    template = os.environ.get("REMINDER_TEMPLATE")
    if not template:
        flag(con, c["id"], "reminder_not_sent", "More than 24 h since they wrote and no REMINDER_TEMPLATE is set.")
        return False
    try:
        wa.template(c["phone"], template, os.environ.get("REMINDER_TEMPLATE_LANG", "en"), [first, drugs],
                    [YES, LATER, TALK])
        return True
    except Exception as e:
        log_.exception("template send failed")
        flag(con, c["id"], "send_failed", str(e))
        return False


def run_reminders(con, wa, today: date | None = None) -> int:
    """The 9 am check. Safe to run more than once a day: each item is reminded once. Returns messages sent."""
    today = today or today_ist()
    t = today.isoformat()
    sent = 0
    people = con.execute("SELECT DISTINCT c.* FROM customers c JOIN items i ON i.customer_id = c.id "
                         "WHERE i.status = 'reminder_set' AND i.remind_on <= ? AND c.consent_at IS NOT NULL "
                         "AND c.opted_out = 0", (t,)).fetchall()
    for c in people:
        # One message per customer, listing everything that runs out in the next week.
        items = con.execute("SELECT * FROM items WHERE customer_id = ? AND status = 'reminder_set' AND remind_on <= ?",
                            (c["id"], (today + timedelta(days=7)).isoformat())).fetchall()
        if _remind(con, wa, c, items, follow_up=False):
            con.executemany("UPDATE items SET status = 'reminder_sent', sent_on = ? WHERE id = ?",
                            [(t, i["id"]) for i in items])
            log(con, c["id"], "reminder_sent", ", ".join(i["drug"] for i in items))
            sent += 1
    # No reply after 2 days: one gentle follow-up. Still nothing 2 days later: the store calls.
    two_days_ago = (today - timedelta(days=2)).isoformat()
    quiet = con.execute("SELECT DISTINCT c.* FROM customers c JOIN items i ON i.customer_id = c.id "
                        "WHERE i.status = 'reminder_sent' AND i.sent_on <= ? AND c.opted_out = 0",
                        (two_days_ago,)).fetchall()
    for c in quiet:
        items = con.execute("SELECT * FROM items WHERE customer_id = ? AND status = 'reminder_sent' AND sent_on <= ?",
                            (c["id"], two_days_ago)).fetchall()
        fresh = [i for i in items if not i["followed_up"]]
        if fresh:
            if _remind(con, wa, c, fresh, follow_up=True):
                con.executemany("UPDATE items SET followed_up = 1, sent_on = ? WHERE id = ?", [(t, i["id"]) for i in fresh])
                log(con, c["id"], "follow_up_sent")
                sent += 1
        else:
            con.executemany("UPDATE items SET status = 'at_risk' WHERE id = ?", [(i["id"],) for i in items])
            flag(con, c["id"], "at_risk", "No reply to the reminder or the follow-up.")
    return sent
