"""本机值守交接接口。仅监听 127.0.0.1。

运行:  python3 -m uvicorn server.api:app --host 127.0.0.1 --port 8471
存储:  环境变量 HANDOVER_STORE,默认 ./data/store.json
"""
from __future__ import annotations

from typing import Optional

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import domain
from .clock import DemoClock, fmt_ts, parse_ts
from .store import Store

app = FastAPI(title="值守交接确认窗口(本机演示)")
store = Store()
clock = DemoClock(parse_ts(store.data["clock"]))


@app.exception_handler(domain.DomainError)
async def domain_error_handler(_: Request, exc: domain.DomainError):
    return JSONResponse(
        status_code=exc.status,
        content={"error": exc.code, "message": exc.message, **exc.extra},
    )


def persist_clock() -> None:
    store.mutate(lambda d: d.__setitem__("clock", fmt_ts(clock.now())))


# ---------- 演示时钟 ----------

class ClockIn(BaseModel):
    set: Optional[str] = None
    advance_minutes: Optional[int] = None


@app.get("/clock")
def get_clock():
    return {"now": fmt_ts(clock.now())}


@app.post("/clock")
def set_clock(body: ClockIn):
    if body.set:
        clock.set(parse_ts(body.set))
    if body.advance_minutes is not None:
        clock.advance_minutes(body.advance_minutes)
    persist_clock()
    return {"now": fmt_ts(clock.now())}


# ---------- 配置与班次 ----------

class ConfigIn(BaseModel):
    open_before_minutes: int
    close_after_minutes: int


@app.post("/config")
def set_config(body: ConfigIn):
    def apply(d):
        d["config"] = body.model_dump()
        return d["config"]
    return store.mutate(apply)


class ShiftIn(BaseModel):
    id: str
    name: str
    start_at: str
    end_at: str


class ShiftsIn(BaseModel):
    shifts: list[ShiftIn]


@app.post("/shifts")
def upsert_shifts(body: ShiftsIn):
    return {"shifts": store.mutate(lambda d: domain.upsert_shifts(d, [s.model_dump() for s in body.shifts]))}


@app.get("/shifts")
def list_shifts():
    now = clock.now()
    return {
        "shifts": [
            {**s, "operable": domain.operable_status(s, store.data["config"], now)}
            for s in store.data["shifts"].values()
        ]
    }


@app.get("/shifts/{shift_id}")
def get_shift(shift_id: str):
    def read(d):
        shift = domain._shift(d, shift_id)
        return {**shift, "operable": domain.operable_status(shift, d["config"], clock.now())}
    return store.mutate(read)


# ---------- 待交接记录 ----------

class RecordIn(BaseModel):
    id: str
    content: str


class RecordsIn(BaseModel):
    records: list[RecordIn]


@app.post("/shifts/{shift_id}/records", status_code=201)
def add_records(shift_id: str, body: RecordsIn):
    return {
        "records": store.mutate(
            lambda d: domain.add_records(d, shift_id, [r.model_dump() for r in body.records])
        )
    }


# ---------- 补记 ----------

class SupplementIn(BaseModel):
    key: str
    content: str


@app.post("/shifts/{shift_id}/supplements", status_code=201)
def add_supplement(shift_id: str, body: SupplementIn):
    return store.mutate(lambda d: domain.add_supplement(d, shift_id, body.key, body.content, clock.now()))


@app.post("/supplements/{sup_id}/accept")
def accept_supplement(sup_id: str):
    return store.mutate(lambda d: domain.accept_supplement(d, sup_id, clock.now()))


@app.get("/supplements/{sup_id}")
def get_supplement(sup_id: str):
    def read(d):
        sup = domain._supplement(d, sup_id)
        return {**sup, "correction_chain": domain.correction_chain(d, "supplement", sup_id)["chain"]}
    return store.mutate(read)


# ---------- 确认 ----------

@app.post("/shifts/{shift_id}/confirm")
def confirm_shift(shift_id: str):
    return store.mutate(lambda d: domain.confirm_shift(d, shift_id, clock.now()))


# ---------- 更正 ----------

class CorrectionIn(BaseModel):
    key: str
    content: str


@app.post("/records/{record_id}/corrections", status_code=201)
def correct_record(record_id: str, body: CorrectionIn):
    return store.mutate(
        lambda d: domain.add_correction(d, "record", record_id, body.key, body.content, clock.now())
    )


@app.post("/supplements/{sup_id}/corrections", status_code=201)
def correct_supplement(sup_id: str, body: CorrectionIn):
    return store.mutate(
        lambda d: domain.add_correction(d, "supplement", sup_id, body.key, body.content, clock.now())
    )


@app.post("/corrections/{cor_id}/corrections", status_code=201)
def correct_correction(cor_id: str, body: CorrectionIn):
    return store.mutate(
        lambda d: domain.add_correction(d, "correction", cor_id, body.key, body.content, clock.now())
    )


# ---------- 查询 ----------

@app.get("/shifts/{shift_id}/records")
def shift_records(shift_id: str):
    return store.mutate(lambda d: domain.shift_records_view(d, shift_id, clock.now()))


@app.get("/records/{record_id}")
def get_record(record_id: str):
    def read(d):
        rec = d["records"].get(record_id)
        if not rec:
            raise domain.DomainError("record_not_found", f"记录 {record_id} 不存在", 404)
        return {**rec, "correction_chain": domain.correction_chain(d, "record", record_id)}
    return store.mutate(read)


@app.get("/health")
def health():
    return {"ok": True}
