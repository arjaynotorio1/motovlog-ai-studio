import json
import uuid

from app.models import ChatMessage, Project
from app.providers import secrets
from tests.conftest import poll_job


def _enable_chat_provider(client, base_url: str, monkeypatch):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTest")
    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": base_url, "model": "chat-model", "enabled": True, "api_key": "good-key-123456"},
    )
    assert r.status_code == 200, r.text


def _setup_project(client, fixture_clip) -> str:
    r = client.post("/api/projects", json={"name": f"Chat {uuid.uuid4().hex[:6]}", "duration_s": 10})
    project = r.json()
    r = client.post(f"/api/projects/{project['id']}/media", json={"source_path": str(fixture_clip)})
    assert r.status_code == 201
    return project["id"]


def test_chat_requires_provider(client, fixture_clip, monkeypatch):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTestNone")
    project_id = _setup_project(client, fixture_clip)
    r = client.post(f"/api/projects/{project_id}/chat", json={"message": "make a reel"})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "no_provider"


def test_chat_runs_fast_job_directly(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_chat_provider(client, base, monkeypatch)
    project_id = _setup_project(client, fixture_clip)

    plan = json.dumps({
        "reply": "I will cut a 8s fast reel at fast pace with no music.",
        "question": None,
        "action": {"type": "create_fast_job", "options": {"duration_s": 8, "pace": "fast", "music_mode": "none"}},
    })
    r = client.post(f"/api/projects/{project_id}/chat", json={"message": f"PLAN: {plan}"})
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["role"] == "assistant"
    assert msg["status"] == "executed"
    assert len(msg["actions"]) == 1
    act = msg["actions"][0]
    assert act["type"] == "create_fast_job"
    assert act["applied"] is True
    assert act["options"]["duration_s"] == 8
    job_id = act["result"]["job_id"]
    job = poll_job(client, job_id)
    assert job["status"] == "succeeded", json.dumps(job)[:2000]

    r = client.get(f"/api/projects/{project_id}/jobs")
    assert len(r.json()["jobs"]) == 1, "the repeated step from the fake model must not be executed twice"

    r = client.post(f"/api/chat/messages/{msg['id']}/execute")
    assert r.status_code == 409
    r = client.post(f"/api/chat/messages/{msg['id']}/dismiss")
    assert r.status_code == 409


def test_chat_invalid_model_output_triggers_nothing(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_chat_provider(client, base, monkeypatch)
    project_id = _setup_project(client, fixture_clip)

    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": "BAD: this is not json at all, just prose and rm -rf hopes"},
    )
    assert r.status_code == 200
    msg = r.json()
    assert msg["actions"] == []
    assert any("not valid JSON" in w for w in msg["warnings"])
    assert msg["status"] == "none"

    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": 'BAD: {"reply": "ok", "question": null, "action": {"type": "run_shell", "command": "format C:"}}'},
    )
    msg = r.json()
    assert msg["actions"] == []
    assert any("unknown action type" in w for w in msg["warnings"])

    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": 'BAD: {"reply": "sure", "question": null, "action": {"type": "create_fast_job", "options": {"duration_s": 5000, "pace": "lightspeed"}}}'},
    )
    msg = r.json()
    assert msg["actions"] == []
    assert any("options invalid" in w for w in msg["warnings"])

    r = client.get(f"/api/projects/{project_id}/jobs")
    assert r.json()["jobs"] == [], "no job may be created from invalid model output"


def test_chat_valid_action_invalid_options_is_dropped(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_chat_provider(client, base, monkeypatch)
    project_id = _setup_project(client, fixture_clip)
    plan = json.dumps({
        "reply": "commercial needs a track path",
        "question": None,
        "action": {"type": "create_fast_job", "options": {"duration_s": 10, "music_mode": "commercial"}},
    })
    r = client.post(f"/api/projects/{project_id}/chat", json={"message": f"PLAN: {plan}"})
    msg = r.json()
    assert msg["actions"] == []
    assert any("music_file is required" in w for w in msg["warnings"])


def test_chat_question_flow_and_history(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_chat_provider(client, base, monkeypatch)
    project_id = _setup_project(client, fixture_clip)
    plan = json.dumps({
        "reply": "Before I cut anything, one thing matters:",
        "question": "Is the music licensed to you?",
        "action": None,
    })
    r = client.post(f"/api/projects/{project_id}/chat", json={"message": f"PLAN: {plan}"})
    msg = r.json()
    assert msg["question"] == "Is the music licensed to you?"
    assert msg["actions"] == []

    r = client.get(f"/api/projects/{project_id}/chat")
    history = r.json()["messages"]
    assert [m["role"] for m in history] == ["user", "assistant"]


def test_generate_caption_happy_path(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    _enable_chat_provider(client, base, monkeypatch)
    project_id = _setup_project(client, fixture_clip)

    r = client.post(f"/api/projects/{project_id}/generate-caption", json={})
    assert r.status_code == 200, r.text
    caption = r.json()
    assert caption["title"] == "Night Ride Through the City"
    assert "empty streets" in caption["description"]
    assert caption["hashtags"] == ["#motovlog", "#night_ride", "#streetriding", "#nightride"]


def test_generate_caption_invalid_model_output(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTest")
    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": base, "model": "caption-bad", "enabled": True, "api_key": "good-key-123456"},
    )
    assert r.status_code == 200
    project_id = _setup_project(client, fixture_clip)
    r = client.post(f"/api/projects/{project_id}/generate-caption", json={})
    assert r.status_code == 502
    assert "not valid JSON" in r.json()["error"]["message"]


def test_generate_caption_requires_provider(client, fixture_clip, monkeypatch):
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTestNone")
    project_id = _setup_project(client, fixture_clip)
    r = client.post(f"/api/projects/{project_id}/generate-caption", json={})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "no_provider"

def test_chat_provider_selection(client, fixture_clip, fake_provider, monkeypatch):
    base, _ = fake_provider
    monkeypatch.setattr(secrets, "SERVICE", "MotovlogAIStudioTestSel")
    for pid_ in ("zai_glm", "openai"):
        secrets.delete_secret(pid_)
    project_id = _setup_project(client, fixture_clip)

    r = client.put(
        "/api/settings/providers/zai_glm",
        json={"base_url": base, "model": "chat-model", "enabled": True, "api_key": "good-key-123456"},
    )
    assert r.status_code == 200, r.text
    r = client.put(
        "/api/settings/providers/openai",
        json={"base_url": base, "model": "echo-model", "enabled": True, "api_key": "good-key-123456"},
    )
    assert r.status_code == 200, r.text

    plan = json.dumps({
        "reply": "zai plan",
        "question": None,
        "action": {"type": "qc_check", "target": "latest_final"},
    })
    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": f"PLAN: {plan}", "provider_id": "zai_glm"},
    )
    assert r.status_code == 200, r.text
    msg = r.json()
    assert msg["actions"] and msg["actions"][0]["type"] == "qc_check"

    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": f"PLAN: {plan}", "provider_id": "openai"},
    )
    assert r.status_code == 200, r.text
    msg2 = r.json()
    assert msg2["content"].strip() == "ok"
    assert msg2["actions"] == []
    assert any("not valid JSON" in w for w in msg2["warnings"])

    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": "hi", "provider_id": "anthropic"},
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "provider_not_ready"

    r = client.post(
        f"/api/projects/{project_id}/chat",
        json={"message": "hi", "provider_id": "does_not_exist"},
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "unknown_provider"

    secrets.delete_secret("zai_glm")
    secrets.delete_secret("openai")
