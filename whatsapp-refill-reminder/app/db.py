"""SQLite storage. One file, created on first run."""
import os
import sqlite3
from datetime import datetime
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")

SCHEMA = """
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  consent_at TEXT,
  opted_out INTEGER NOT NULL DEFAULT 0,
  last_inbound_at TEXT
);
-- One row per order: a new prescription photo, or a repeat order from a reminder.
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL CHECK (kind IN ('new', 'repeat')),
  media_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  amount_rupees INTEGER,
  verified_by TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  order_id INTEGER NOT NULL REFERENCES orders(id),
  drug TEXT NOT NULL,
  qty INTEGER NOT NULL,
  dose TEXT,
  days_supply INTEGER,
  dispensed_on TEXT NOT NULL,
  last_dose TEXT,
  remind_on TEXT,
  -- reminder_set -> reminder_sent -> (reorder | snoozed back to reminder_set | escalated) ; refilled when replaced
  status TEXT NOT NULL,
  snoozes INTEGER NOT NULL DEFAULT 0,
  sent_on TEXT,
  followed_up INTEGER NOT NULL DEFAULT 0
);
-- Things a person at the store must deal with.
CREATE TABLE IF NOT EXISTS flags (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  reason TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER,
  type TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
-- WhatsApp redelivers webhooks; each message id is handled once.
CREATE TABLE IF NOT EXISTS seen_messages (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS jobs (day TEXT PRIMARY KEY);
"""


def now() -> str:
    return datetime.now(IST).isoformat(timespec="seconds")


def connect(path: str | None = None) -> sqlite3.Connection:
    con = sqlite3.connect(path or os.environ.get("DB_PATH", "refill.db"), check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.executescript(SCHEMA)
    return con


def log(con, customer_id, type_, detail=""):
    con.execute("INSERT INTO events (customer_id, type, detail, at) VALUES (?, ?, ?, ?)",
                (customer_id, type_, detail, now()))


def flag(con, customer_id, reason, detail=""):
    con.execute("INSERT INTO flags (customer_id, reason, detail, created_at) VALUES (?, ?, ?, ?)",
                (customer_id, reason, detail, now()))
