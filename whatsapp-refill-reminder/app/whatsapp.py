"""Talks to the WhatsApp Cloud API (Meta). Only the calls this app needs."""
import hashlib
import hmac
import os

import httpx

GRAPH = "https://graph.facebook.com/" + os.environ.get("GRAPH_VERSION", "v26.0")


def signature_ok(raw_body: bytes, header: str | None, app_secret: str) -> bool:
    """Check X-Hub-Signature-256 against the raw body, so fake webhook calls are refused."""
    if not app_secret or not header or not header.startswith("sha256="):
        return False
    expected = hmac.new(app_secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header.removeprefix("sha256="))


class WhatsApp:
    def __init__(self, token: str, phone_number_id: str):
        self.http = httpx.Client(base_url=GRAPH, headers={"Authorization": f"Bearer {token}"}, timeout=20)
        self.phone_number_id = phone_number_id

    def _send(self, to: str, body: dict) -> None:
        r = self.http.post(f"/{self.phone_number_id}/messages",
                           json={"messaging_product": "whatsapp", "to": to, **body})
        r.raise_for_status()

    def text(self, to: str, text: str) -> None:
        self._send(to, {"type": "text", "text": {"body": text}})

    def buttons(self, to: str, text: str, buttons: list[tuple[str, str]]) -> None:
        """Up to 3 quick-reply buttons: (id, title), title at most 20 characters."""
        self._send(to, {"type": "interactive", "interactive": {
            "type": "button", "body": {"text": text},
            "action": {"buttons": [{"type": "reply", "reply": {"id": i, "title": t}} for i, t in buttons]}}})

    def template(self, to: str, name: str, lang: str, params: list[str], button_payloads: list[str]) -> None:
        """An approved template, needed to message someone more than 24 hours after they last wrote."""
        components = [{"type": "body", "parameters": [{"type": "text", "text": p} for p in params]}]
        components += [{"type": "button", "sub_type": "quick_reply", "index": str(i),
                        "parameters": [{"type": "payload", "payload": p}]} for i, p in enumerate(button_payloads)]
        self._send(to, {"type": "template", "template": {"name": name, "language": {"code": lang},
                                                         "components": components}})

    def media(self, media_id: str) -> tuple[bytes, str]:
        """Download a photo the customer sent. Returns (bytes, content type)."""
        meta = self.http.get(f"/{media_id}")
        meta.raise_for_status()
        r = self.http.get(meta.json()["url"])
        r.raise_for_status()
        return r.content, r.headers.get("content-type", "image/jpeg")
