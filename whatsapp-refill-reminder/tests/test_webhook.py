import hashlib
import hmac
import json

import pytest
from fastapi.testclient import TestClient

from app import main

SECRET = "test-secret"


@pytest.fixture
def client(monkeypatch, tmp_path):
    for k, v in dict(WHATSAPP_TOKEN="t", WHATSAPP_PHONE_NUMBER_ID="1", WHATSAPP_APP_SECRET=SECRET,
                     WHATSAPP_VERIFY_TOKEN="verify-me", ADMIN_PASSWORD="pw", DAILY_JOB="off",
                     DB_PATH=str(tmp_path / "t.db")).items():
        monkeypatch.setenv(k, v)

    class FakeWA:
        sent = []
        def text(self, to, text): self.sent.append(text)
        def buttons(self, to, text, b): self.sent.append(text)

    main.state["wa"] = FakeWA()
    with TestClient(main.app) as c:
        yield c
    main.state.clear()


def signed(body: dict):
    raw = json.dumps(body).encode()
    sig = "sha256=" + hmac.new(SECRET.encode(), raw, hashlib.sha256).hexdigest()
    return raw, {"x-hub-signature-256": sig, "content-type": "application/json"}


MSG = {"entry": [{"changes": [{"value": {
    "contacts": [{"wa_id": "919900000001", "profile": {"name": "Rajesh"}}],
    "messages": [{"id": "wamid.1", "from": "919900000001", "type": "text", "text": {"body": "hi"}}]}}]}]}


def test_handshake(client):
    q = {"hub.mode": "subscribe", "hub.verify_token": "verify-me", "hub.challenge": "42"}
    assert client.get("/webhook", params=q).text == "42"
    assert client.get("/webhook", params={**q, "hub.verify_token": "wrong"}).status_code == 403


def test_unsigned_is_refused(client):
    assert client.post("/webhook", json=MSG).status_code == 401


def test_signed_message_gets_consent_question(client):
    raw, headers = signed(MSG)
    assert client.post("/webhook", content=raw, headers=headers).status_code == 200
    assert "refill reminders" in main.state["wa"].sent[-1]


def test_store_page_needs_password(client):
    assert client.get("/").status_code == 401
    assert client.get("/", auth=("store", "pw")).status_code == 200


def test_forms_from_other_sites_are_refused(client):
    r = client.post("/run-reminders", auth=("store", "pw"), headers={"origin": "https://evil.example"})
    assert r.status_code == 403
