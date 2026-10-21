import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app.providers import registry, secrets
from app.providers import clients as provider_clients


@pytest.fixture(scope="module")
def fake_provider():
    state = {"openai_hits": 0, "anthropic_hits": 0}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _send(self, status: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}")
            if self.path.endswith("/chat/completions"):
                state["openai_hits"] += 1
                auth = self.headers.get("Authorization") or ""
                if auth != "Bearer good-key-123456":
                    self._send(401, {"error": {"message": "invalid api key", "code": "AUTH_ERROR"}})
                    return
                if body.get("model") == "bogus-model":
                    self._send(400, {"error": {"message": "model not found"}})
                    return
                self._send(200, {
                    "id": "chatcmpl-test",
                    "choices": [{"message": {"role": "assistant", "content": "ok"}}],
                })
            elif self.path.endswith("/v1/messages") or self.path.endswith("/messages"):
                state["anthropic_hits"] += 1
                if self.headers.get("x-api-key") != "good-key-123456":
                    self._send(401, {"error": {"message": "invalid x-api-key"}})
                    return
                self._send(200, {
                    "id": "msg_test",
                    "content": [{"type": "text", "text": "ok"}],
                })
            else:
                self._send(404, {"error": {"message": "not found"}})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}", state
    server.shutdown()


SECRET_MARKER = "sk-super-secret-value-98765"


def test_registry_defaults():
    assert registry.get_def("zai_glm") is not None
    zai = registry.get_def("zai_glm")
    assert zai.protocol == "openai_chat"
    assert zai.default_base_url.startswith("https://api.z.ai/api/paas/v4")
    assert any("Coding Plan" in n for n in zai.notes)
    assert registry.get_def("nope") is None


def test_openai_chat_success_and_failures(fake_provider):
    base, state = fake_provider
    result = provider_clients.test_connection("test", "openai_chat", "good-key-123456", base, "glm-5.3-flash")
    assert result.ok, result.as_dict()
    assert result.reply_preview == "ok"
    assert result.latency_ms is not None

    bad = provider_clients.test_connection("test", "openai_chat", "wrong-key-000001", base, "glm-5.3-flash")
    assert not bad.ok
    assert bad.http_status == 401
    assert bad.error_code == "http_401"
    assert "wrong-key-000001" not in (bad.error_message or "")

    bogus = provider_clients.test_connection("test", "openai_chat", "good-key-123456", base, "bogus-model")
    assert not bogus.ok
    assert bogus.http_status == 400


def test_anthropic_success(fake_provider):
    base, _ = fake_provider
    result = provider_clients.test_connection("test", "anthropic", "good-key-123456", base + "/v1", "claude-test")
    assert result.ok, result.as_dict()
    assert result.reply_preview == "ok"


def test_unreachable_host():
    result = provider_clients.test_connection("test", "openai_chat", "k" * 20, "http://127.0.0.1:9", "m", timeout=3)
    assert not result.ok
    assert result.error_code in {"unreachable", "timeout", "http_error"}


def test_redaction():
    text = "failed for key sk-super-secret-value-98765 with 401"
    assert SECRET_MARKER not in secrets.redact(text, SECRET_MARKER)
    assert "***REDACTED***" in secrets.redact(text, SECRET_MARKER)


def test_settings_masking_roundtrip(client, monkeypatch):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTest")
    secrets.delete_secret("zai_glm")

    r = client.get("/api/settings/providers")
    assert r.status_code == 200
    listing = r.json()
    providers = {p["id"]: p for p in listing["providers"]}
    assert set(providers) == {"zai_glm", "openai", "anthropic"}
    assert providers["zai_glm"]["api_key_set"] is False
    assert "secret_backend" in listing and "WinVault" in listing["secret_backend"]

    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": "http://example.invalid/v4", "model": "glm-5.3-flash",
              "enabled": True, "api_key": SECRET_MARKER},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["api_key_set"] is True
    assert SECRET_MARKER not in json.dumps(body)

    r = client.get("/api/settings/providers")
    dump = json.dumps(r.json())
    assert SECRET_MARKER not in dump
    providers = {p["id"]: p for p in r.json()["providers"]}
    assert providers["zai_glm"]["api_key_set"] is True
    assert providers["zai_glm"]["enabled"] is True
    assert providers["zai_glm"]["configured"] is True

    stored = secrets.get_secret("zai_glm")
    assert stored == SECRET_MARKER

    r = client.delete("/api/settings/providers/zai_glm/key")
    assert r.status_code == 200
    assert r.json()["key_removed"] is True
    assert secrets.has_secret("zai_glm") is False


def test_test_endpoint_no_key(client, monkeypatch):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTest")
    secrets.delete_secret("openai")
    r = client.post("/api/settings/providers/openai/test", json={})
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["code"] == "no_api_key"
    assert "platform.openai.com" in detail["message"]


def test_test_endpoint_oneshot_key(fake_provider, client, monkeypatch):
    base, _ = fake_provider
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTest")
    r = client.put(
        "/api/settings/providers/openai",
        json={"base_url": base, "model": "glm-5.3-flash"},
    )
    assert r.status_code == 200
    r = client.post(
        "/api/settings/providers/openai/test",
        json={"api_key": "good-key-123456"},
    )
    assert r.status_code == 200
    result = r.json()
    assert result["ok"] is True
    assert result["protocol"] == "openai_chat"
    assert "good-key-123456" not in json.dumps(result)


def test_test_endpoint_actionable_401(fake_provider, client, monkeypatch):
    base, _ = fake_provider
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTest")
    r = client.put("/api/settings/providers/anthropic", json={"base_url": base + "/v1"})
    assert r.status_code == 200
    r = client.post(
        "/api/settings/providers/anthropic/test",
        json={"api_key": "wrong-key-000001"},
    )
    assert r.status_code == 200
    result = r.json()
    assert result["ok"] is False
    assert result["http_status"] == 401
    assert "rejected" in result["error"]["message"]
    assert "wrong-key-000001" not in json.dumps(result)


def test_unknown_provider_404(client):
    assert client.get("/api/settings/providers/nope").status_code == 404
    r = client.put("/api/settings/providers/nope", json={"model": "x"})
    assert r.status_code == 404


def test_invalid_base_url_rejected(client):
    r = client.put("/api/settings/providers/openai", json={"base_url": "ftp://bad"})
    assert r.status_code == 422
