"""核心语义测试:窗口规则、跨班补记、确认与更正链、幂等、重启一致性。"""
import os

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    store = str(tmp_path / "store.json")
    monkeypatch.setenv("HANDOVER_STORE", store)
    # 每个用例独立存储,重新构建 app
    import importlib

    import server.store as store_mod
    importlib.reload(store_mod)
    import server.api as api_mod
    importlib.reload(api_mod)
    with TestClient(api_mod.app) as c:
        yield c, store


def seed(c):
    c.post("/shifts", json={"shifts": [
        {"id": "A", "name": "一班", "start_at": "2026-11-30T08:00:00+00:00",
         "end_at": "2026-11-30T16:00:00+00:00"},
        {"id": "B", "name": "二班", "start_at": "2026-11-30T16:00:00+00:00",
         "end_at": "2026-12-01T00:00:00+00:00"},
    ]})
    c.post("/shifts/A/records", json={"records": [{"id": "R1", "content": "原始记录"}]})


def test_window_states(client):
    c, _ = client
    seed(c)
    c.post("/clock", json={"set": "2026-11-30T15:00:00+00:00"})
    assert c.get("/shifts/A").json()["operable"]["window_state"] == "before_window"
    c.post("/clock", json={"set": "2026-11-30T15:30:00+00:00"})
    assert c.get("/shifts/A").json()["operable"]["window_state"] == "in_window"
    c.post("/clock", json={"set": "2026-11-30T16:30:00+00:00"})
    assert c.get("/shifts/A").json()["operable"]["window_state"] == "in_window"
    c.post("/clock", json={"set": "2026-11-30T16:31:00+00:00"})
    assert c.get("/shifts/A").json()["operable"]["window_state"] == "after_window"


def test_supplement_before_window_rejected(client):
    c, _ = client
    seed(c)
    c.post("/clock", json={"set": "2026-11-30T15:00:00+00:00"})
    r = c.post("/shifts/A/supplements", json={"key": "s0", "content": "太早了"})
    assert r.status_code == 409 and r.json()["error"] == "window_not_open"


def test_late_supplement_pending_not_mixed(client):
    c, _ = client
    seed(c)
    c.post("/clock", json={"set": "2026-11-30T15:45:00+00:00"})
    s1 = c.post("/shifts/A/supplements", json={"key": "s1", "content": "窗口内补记"}).json()
    assert s1["status"] == "effective"
    c.post("/clock", json={"set": "2026-11-30T16:40:00+00:00"})
    s2 = c.post("/shifts/A/supplements", json={"key": "s2", "content": "迟到补记"}).json()
    assert s2["status"] == "pending_confirmation" and s2["shift_id"] == "A"
    view = c.get("/shifts/A/records").json()
    eff = [s["id"] for s in view["supplements"]["effective"]]
    pen = [s["id"] for s in view["supplements"]["pending_confirmation"]]
    assert s1["id"] in eff and s2["id"] not in eff and s2["id"] in pen


def test_confirm_and_correction_chain(client):
    c, _ = client
    seed(c)
    c.post("/clock", json={"set": "2026-11-30T15:45:00+00:00"})
    # 确认前不能更正
    r = c.post("/records/R1/corrections", json={"key": "c0", "content": "x"})
    assert r.status_code == 409
    conf = c.post("/shifts/A/confirm").json()
    assert conf["status"] == "confirmed" and conf["fixed_records"] == ["R1"]
    # 确认后不能再录入待交接记录
    assert c.post("/shifts/A/records", json={"records": [{"id": "R2", "content": "y"}]}).status_code == 409
    cor1 = c.post("/records/R1/corrections", json={"key": "c1", "content": "第一次更正"}).json()
    cor2 = c.post(f"/corrections/{cor1['id']}/corrections",
                  json={"key": "c2", "content": "第二次更正"}).json()
    chain = c.get("/records/R1").json()["correction_chain"]["chain"]
    assert [n["id"] for n in chain] == ["R1", cor1["id"], cor2["id"]]
    assert chain[-1]["is_current_effective"] and not chain[0]["is_current_effective"]


def test_idempotent_supplement_and_confirm(client):
    c, _ = client
    seed(c)
    c.post("/clock", json={"set": "2026-11-30T15:45:00+00:00"})
    s1 = c.post("/shifts/A/supplements", json={"key": "s1", "content": "补记"}).json()
    s1b = c.post("/shifts/A/supplements", json={"key": "s1", "content": "换个内容"}).json()
    assert s1b["idempotent_replay"] and s1b["id"] == s1["id"] and s1b["content"] == "补记"
    conf = c.post("/shifts/A/confirm").json()
    conf2 = c.post("/shifts/A/confirm").json()
    assert conf2["idempotent_replay"] and conf2["confirmed_at"] == conf["confirmed_at"]
    view = c.get("/shifts/A/records").json()
    assert len(view["supplements"]["effective"]) == 1


def test_restart_keeps_semantics(client, monkeypatch):
    c, store = client
    seed(c)
    c.post("/clock", json={"set": "2026-11-30T15:45:00+00:00"})
    c.post("/shifts/A/supplements", json={"key": "s1", "content": "窗口内补记"})
    c.post("/shifts/A/confirm")
    # 时钟推进到窗口后,然后"重启"(用同一存储文件重建 app)
    c.post("/clock", json={"set": "2026-11-30T16:40:00+00:00"})
    s2 = c.post("/shifts/A/supplements", json={"key": "s2", "content": "迟到补记"}).json()
    before = c.get("/shifts/A/records").json()

    import importlib

    import server.store as store_mod
    importlib.reload(store_mod)
    import server.api as api_mod
    importlib.reload(api_mod)
    with TestClient(api_mod.app) as c2:
        after = c2.get("/shifts/A/records").json()
        assert after["supplements"] == before["supplements"]
        assert after["operable"]["window_state"] == "after_window"
        # 重启后重复提交同 key,仍是同一条待确认
        s2b = c2.post("/shifts/A/supplements", json={"key": "s2", "content": "重发"}).json()
        assert s2b["idempotent_replay"] and s2b["id"] == s2["id"]
        # 重启后窗口外确认仍被拒绝(已确认的班次除外,返回幂等结果)
        conf = c2.post("/shifts/A/confirm").json()
        assert conf["idempotent_replay"] and conf["status"] == "confirmed"
