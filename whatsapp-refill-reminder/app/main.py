"""The web app: WhatsApp webhook, the pharmacist/owner page, and the daily 9 am job."""
import json
import logging
import os
import secrets
import threading
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from html import escape
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.security import HTTPBasic, HTTPBasicCredentials

from . import bot, db
from .whatsapp import WhatsApp, signature_ok

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("refill")
LOCK = threading.Lock()  # one SQLite connection, shared by the webhook, the page and the 9 am job
state: dict = {}


def env(name: str) -> str:
    v = os.environ.get(name)
    if not v:
        raise RuntimeError(f"Set {name} in .env (see .env.example).")
    return v


def daily_job(stop: threading.Event) -> None:
    while not stop.wait(300):  # look every 5 minutes
        now = datetime.now(db.IST)
        if now.hour < 9:
            continue
        with LOCK:
            con = state["con"]
            if con.execute("SELECT 1 FROM jobs WHERE day = ?", (now.date().isoformat(),)).fetchone():
                continue
            try:
                n = bot.run_reminders(con, state["wa"])
                con.execute("INSERT INTO jobs (day) VALUES (?)", (now.date().isoformat(),))
                con.commit()
                log.info("9 am check: %s reminders sent", n)
            except Exception:
                con.rollback()
                log.exception("9 am check failed; will retry in 5 minutes")


@asynccontextmanager
async def lifespan(app: FastAPI):
    for name in ("WHATSAPP_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN",
                 "ADMIN_PASSWORD"):
        env(name)
    state["con"] = db.connect()
    state["wa"] = state.get("wa") or WhatsApp(env("WHATSAPP_TOKEN"), env("WHATSAPP_PHONE_NUMBER_ID"))
    stop = threading.Event()
    if os.environ.get("DAILY_JOB", "on") == "on":
        threading.Thread(target=daily_job, args=(stop,), daemon=True).start()
    yield
    stop.set()
    state["con"].close()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


# ---------- WhatsApp webhook ----------
@app.get("/webhook")
def verify(request: Request):
    q = request.query_params
    if q.get("hub.mode") == "subscribe" and secrets.compare_digest(q.get("hub.verify_token", ""),
                                                                  env("WHATSAPP_VERIFY_TOKEN")):
        return PlainTextResponse(q.get("hub.challenge", ""))
    raise HTTPException(403)


@app.post("/webhook")
async def receive(request: Request):
    raw = await request.body()
    if not signature_ok(raw, request.headers.get("x-hub-signature-256"), env("WHATSAPP_APP_SECRET")):
        raise HTTPException(401)
    try:
        payload = json.loads(raw)
    except ValueError:
        return {"ok": True}  # signed but not JSON: nothing to do, and no point in Meta retrying
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            value = change.get("value", {})
            names = {c.get("wa_id"): c.get("profile", {}).get("name") for c in value.get("contacts", [])}
            for msg in value.get("messages", []):
                with LOCK:
                    con = state["con"]
                    try:
                        bot.handle(con, state["wa"], msg, names.get(msg.get("from")))
                        con.commit()
                    except Exception:
                        con.rollback()
                        log.exception("could not handle message %s", msg.get("id"))
    return {"ok": True}


# ---------- the store's page ----------
basic = HTTPBasic()


def admin(request: Request, cred: HTTPBasicCredentials = Depends(basic)) -> None:
    ok = secrets.compare_digest(cred.username, os.environ.get("ADMIN_USER", "store")) and \
        secrets.compare_digest(cred.password, env("ADMIN_PASSWORD"))
    if not ok:
        raise HTTPException(401, headers={"WWW-Authenticate": "Basic"})
    if request.method == "POST":  # the browser re-sends the password by itself, so refuse forms from other sites
        origin = request.headers.get("origin") or request.headers.get("referer") or ""
        if urlparse(origin).netloc != request.url.netloc:
            raise HTTPException(403, "Form came from another site.")


CSS = """body{font:16px/1.5 system-ui,sans-serif;max-width:1000px;margin:0 auto;padding:16px;color:#1d2422;background:#f6f2ea}
h1{font-size:28px;margin:8px 0}h2{font-size:16px;margin:24px 0 8px}small,.muted{color:#66706c;font-size:13px}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden}
td,th{padding:8px 10px;border-top:1px solid #e6e0d4;text-align:left;vertical-align:top;font-size:15px}th{background:#efe9dd;font-size:13px}
a{color:#0f4c5c}button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid #0f4c5c;background:#0f4c5c;color:#fff;cursor:pointer}
button.quiet{background:#fff;color:#0f4c5c}button.bad{background:#fff;color:#b3361f;border-color:#b3361f}
input{font:inherit;padding:6px 8px;border:1px solid #d6cfbf;border-radius:8px;width:100%;box-sizing:border-box}
.red td:first-child{border-left:3px solid #e8553a}.grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}
@media(max-width:760px){.grid{grid-template-columns:1fr}} img{max-width:100%;border-radius:10px;border:1px solid #d6cfbf}
form.inline{display:inline}.row{display:flex;gap:8px;align-items:end;flex-wrap:wrap}"""


def page(title: str, body: str) -> HTMLResponse:
    return HTMLResponse(f"<!doctype html><html lang=en><head><meta charset=utf-8>"
                        f"<meta name=viewport content='width=device-width,initial-scale=1'><title>{escape(title)}</title>"
                        f"<style>{CSS}</style></head><body>{body}</body></html>")


def who(r) -> str:
    return f"{escape(r['name'] or 'No name')}<br><small>+{escape(r['phone'])}</small>"


def table(headers: list[str], rows: list[str], empty: str) -> str:
    if not rows:
        return f"<p class=muted>{empty}</p>"
    return "<table><tr>" + "".join(f"<th>{h}</th>" for h in headers) + "</tr>" + "".join(rows) + "</table>"


@app.get("/", response_class=HTMLResponse, dependencies=[Depends(admin)])
def dashboard():
    t = bot.today_ist()
    week = (t + timedelta(days=7)).isoformat()
    with LOCK:
        con = state["con"]
        pending = con.execute("SELECT o.*, c.name, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id "
                              "WHERE o.status = 'pending' ORDER BY o.created_at").fetchall()
        flags = con.execute("SELECT f.*, c.name, c.phone FROM flags f JOIN customers c ON c.id = f.customer_id "
                            "WHERE f.resolved_at IS NULL ORDER BY f.created_at").fetchall()
        due = con.execute("SELECT i.*, c.name, c.phone FROM items i JOIN customers c ON c.id = i.customer_id "
                          "WHERE i.status IN ('reminder_set', 'reminder_sent') AND i.remind_on <= ? ORDER BY i.remind_on",
                          (t.isoformat(),)).fetchall()
        soon = con.execute("SELECT i.*, c.name, c.phone FROM items i JOIN customers c ON c.id = i.customer_id "
                           "WHERE i.status = 'reminder_set' AND i.remind_on > ? AND i.remind_on <= ? ORDER BY i.remind_on",
                           (t.isoformat(), week)).fetchall()
        late = con.execute("SELECT i.*, c.name, c.phone FROM items i JOIN customers c ON c.id = i.customer_id "
                           "WHERE i.status IN ('reminder_sent', 'at_risk', 'escalated') AND i.last_dose < ? "
                           "ORDER BY i.last_dose", (t.isoformat(),)).fetchall()
    rows_p = [f"<tr><td>{who(o)}</td><td>{'Repeat order' if o['kind'] == 'repeat' else 'New prescription'}</td>"
              f"<td><small>{escape(o['created_at'][:16].replace('T', ' '))}</small></td>"
              f"<td><a href='/orders/{o['id']}'>Check →</a></td></tr>" for o in pending]
    rows_f = [f"<tr class=red><td>{who(f)}</td><td>{escape(f['reason'].replace('_', ' '))}<br>"
              f"<small>{escape(f['detail'] or '')}</small></td><td><form class=inline method=post action='/flags/{f['id']}/done'>"
              f"<button class=quiet>Done</button></form></td></tr>" for f in flags]
    item = lambda i, extra: (f"<tr><td>{who(i)}</td><td>{escape(i['drug'])}</td>"
                             f"<td>{bot.fmt(i['last_dose'])}</td><td>{extra}</td></tr>")
    rows_d = [item(i, "✓ sent" if i["status"] == "reminder_sent" else "sends at 9 am") for i in due]
    rows_s = [item(i, bot.fmt(i["remind_on"])) for i in soon]
    rows_l = [item(i, f"{(t - date.fromisoformat(i['last_dose'])).days} days late") for i in late]
    body = f"""<h1>{escape(bot.STORE)}</h1><p class=muted>{t.strftime('%A, %d %b %Y')} · reminders send themselves at 9 am</p>
    <h2>Waiting for the pharmacist · {len(pending)}</h2>{table(['Customer', 'What', 'When', ''], rows_p, 'Nothing to check.')}
    <h2>Call these people · {len(flags)}</h2>{table(['Customer', 'Why', ''], rows_f, 'Nobody to call.')}
    <h2>Due today · {len(due)}</h2>{table(['Customer', 'Medicine', 'Runs out', ''], rows_d, 'No reminders today.')}
    <h2>Due this week · {len(soon)}</h2>{table(['Customer', 'Medicine', 'Runs out', 'Reminder'], rows_s, 'Nothing this week.')}
    <h2>Past due, no reorder · {len(late)}</h2>{table(['Customer', 'Medicine', 'Ran out', ''], rows_l, 'Nobody is late.')}
    <h2>Test the 9 am check</h2><form method=post action='/run-reminders' class=row>
    <label>Pretend today is<input type=date name=as_of value='{t.isoformat()}'></label><button>Run it now</button></form>
    <p class=muted>Sends real WhatsApp messages to customers whose reminder date is on or before that day.</p>"""
    return page(bot.STORE, body)


@app.get("/orders/{order_id}", response_class=HTMLResponse, dependencies=[Depends(admin)])
def order_page(order_id: int):
    with LOCK:
        con = state["con"]
        o = con.execute("SELECT o.*, c.name, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id "
                        "WHERE o.id = ?", (order_id,)).fetchone()
        if not o:
            raise HTTPException(404)
        prev = con.execute("SELECT * FROM items WHERE customer_id = ? AND status = 'reorder'", (o["customer_id"],)).fetchall()
    rows = [dict(drug=i["drug"], qty=i["qty"], dose=i["dose"] or "", days="" if i["dose"] else (i["days_supply"] or ""))
            for i in prev] + [dict(drug="", qty="", dose="", days="")] * (2 if prev else 4)
    fields = "".join(
        f"<div class=row><label style='flex:3'>Medicine<input name=drug_{n} value='{escape(str(r['drug']))}'></label>"
        f"<label style='flex:1'>Qty<input name=qty_{n} inputmode=numeric value='{r['qty']}'></label>"
        f"<label style='flex:1'>Dose<input name=dose_{n} placeholder='1-0-1' value='{escape(str(r['dose']))}'></label>"
        f"<label style='flex:1'>Days<input name=days_{n} inputmode=numeric placeholder='if no dose' value='{r['days']}'></label></div>"
        for n, r in enumerate(rows))
    photo = f"<img src='/media/{order_id}' alt='Prescription photo'>" if o["media_id"] else \
        "<p class=muted>Repeat order from a reminder. Check it against their last prescription.</p>"
    done = o["status"] != "pending"
    form = f"<p><b>{escape(o['status'].title())}</b> by {escape(o['verified_by'] or '')}.</p>" if done else f"""
      <form method=post action='/orders/{order_id}/approve'>{fields}
      <p class=muted>Dose is morning-afternoon-night, like 1-0-1. For inhalers, insulin, drops or "as needed",
      leave dose empty and type the days the supply lasts, or leave both empty for no reminder.</p>
      <div class=row><label style='flex:1'>Total (₹)<input name=amount inputmode=numeric required></label>
      <label style='flex:1'>Pharmacist<input name=pharmacist required value='{escape(os.environ.get("PHARMACIST_NAME", ""))}'></label>
      <button>Approve and message</button></div></form>
      <form method=post action='/orders/{order_id}/reject' class=row style='margin-top:16px'>
      <label style='flex:3'>Problem (only the store sees this)<input name=reason></label>
      <label style='flex:1'>Pharmacist<input name=pharmacist required value='{escape(os.environ.get("PHARMACIST_NAME", ""))}'></label>
      <button class=bad>Reject and call</button></form>"""
    return page("Check order", f"<p><a href='/'>← Back</a></p><h1>{who(o)}</h1><div class=grid><div>{photo}</div>"
                               f"<div>{form}</div></div>")


def num(v, name: str, low: int = 0) -> int:
    try:
        n = int(str(v).strip())
    except ValueError:
        raise HTTPException(400, f"{name} must be a whole number.")
    if n < low:
        raise HTTPException(400, f"{name} must be at least {low}.")
    return n


@app.post("/orders/{order_id}/approve", dependencies=[Depends(admin)])
async def approve(order_id: int, request: Request):
    f = await request.form()
    rows = []
    for n in range(20):
        drug = str(f.get(f"drug_{n}", "")).strip()
        if not drug:
            continue
        rows.append(dict(drug=drug[:80], qty=num(f.get(f"qty_{n}"), f"Qty for {drug}", 1),
                         dose=str(f.get(f"dose_{n}", "")).strip()[:20],
                         days=num(f[f"days_{n}"], f"Days for {drug}", 1) if str(f.get(f"days_{n}", "")).strip() else None))
    if not rows:
        raise HTTPException(400, "Add at least one medicine.")
    pharmacist = str(f.get("pharmacist", "")).strip()[:60]
    if not pharmacist:
        raise HTTPException(400, "Pharmacist name is needed for the record.")
    with LOCK:
        con = state["con"]
        try:
            bot.approve(con, state["wa"], order_id, rows, num(f.get("amount"), "Total"), pharmacist)
            con.commit()
        except ValueError as e:
            con.rollback()
            raise HTTPException(409, str(e))
    return RedirectResponse("/", 303)


@app.post("/orders/{order_id}/reject", dependencies=[Depends(admin)])
async def reject(order_id: int, request: Request):
    f = await request.form()
    pharmacist = str(f.get("pharmacist", "")).strip()[:60]
    if not pharmacist:
        raise HTTPException(400, "Pharmacist name is needed for the record.")
    with LOCK:
        con = state["con"]
        try:
            bot.reject(con, state["wa"], order_id, pharmacist, str(f.get("reason", ""))[:200])
            con.commit()
        except ValueError as e:
            con.rollback()
            raise HTTPException(409, str(e))
    return RedirectResponse("/", 303)


@app.get("/media/{order_id}", dependencies=[Depends(admin)])
def media(order_id: int):
    with LOCK:
        o = state["con"].execute("SELECT media_id FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not o or not o["media_id"]:
        raise HTTPException(404)
    content, kind = state["wa"].media(o["media_id"])
    return Response(content, media_type=kind, headers={"Cache-Control": "private, max-age=3600"})


@app.post("/flags/{flag_id}/done", dependencies=[Depends(admin)])
def flag_done(flag_id: int):
    with LOCK:
        state["con"].execute("UPDATE flags SET resolved_at = ? WHERE id = ?", (db.now(), flag_id))
        state["con"].commit()
    return RedirectResponse("/", 303)


@app.post("/run-reminders", dependencies=[Depends(admin)])
async def run_now(request: Request):
    f = await request.form()
    try:
        as_of = date.fromisoformat(str(f.get("as_of"))) if f.get("as_of") else None
    except ValueError:
        raise HTTPException(400, "Pick a date.")
    with LOCK:
        con = state["con"]
        bot.run_reminders(con, state["wa"], as_of)
        con.commit()
    return RedirectResponse("/", 303)
