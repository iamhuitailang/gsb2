"""本地 Web 服务（仅监听 127.0.0.1，无第三方依赖）。

关键一致性保证：
- /api/preview 与 /api/export 调用同一个 render_mix()；
- preview 把渲染结果缓存在内存，export 直接把同一字节写盘，
  因此“预览听到的”与“导出得到的”逐字节相同。

接口：
  POST /api/load     {voice_path, music_path, voice_start?, music_start?}
  POST /api/generate {out_dir}              程序生成测试音块并载入
  POST /api/params   VAD/ducking/轨道音量/人工区域参数
  GET  /api/state    时间轴、波形点、电平、旁白段、包络点
  GET  /api/preview  渲染结果 WAV（支持 Range，供 <audio> 播放）
  POST /api/export   {path} 同一渲染字节写盘，绝不覆盖
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import numpy as np

from ducking_tool.audio_io import (
    load_audio, peak_db, rms_db, waveform_peaks, write_audio,
)
from ducking_tool.envelope import DuckParams, ManualRegion
from ducking_tool.render import Session, Track, render_mix
from ducking_tool.synth import generate_set
from ducking_tool.vad import VadParams

WEB_DIR = "web"


class AppState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.session = Session()
        self._preview_cache: tuple[int, bytes] | None = None

    # ------------------------------------------------------------
    def load(self, voice_path: str, music_path: str,
             voice_start: float = 0.0, music_start: float = 0.0) -> dict:
        voice = load_audio(voice_path, target_sr=24000)
        music = load_audio(music_path, target_sr=voice.sr)
        with self.lock:
            self.session = Session(
                voice=Track(voice, start=voice_start),
                music=Track(music, start=music_start),
                vad_params=VadParams(),
                duck_params=DuckParams(),
                manual=[],
            )
            self._preview_cache = None
        return self.state()

    def generate(self, out_dir: str) -> dict:
        paths = generate_set(out_dir)
        return self.load(paths["voice_intermittent"], paths["music"])

    def set_params(self, body: dict) -> dict:
        with self.lock:
            s = self.session
            if s.voice is None:
                raise ValueError("请先载入音频")
            if "vad" in body:
                s.vad_params = VadParams(
                    sensitivity=float(body["vad"].get(
                        "sensitivity", s.vad_params.sensitivity)),
                    gap_ms=float(body["vad"].get(
                        "gap_ms", s.vad_params.gap_ms)),
                )
            if "duck" in body:
                s.duck_params = DuckParams(
                    duck_db=float(body["duck"].get(
                        "duck_db", s.duck_params.duck_db)),
                    lead_in_s=float(body["duck"].get(
                        "lead_in_s", s.duck_params.lead_in_s)),
                    release_s=float(body["duck"].get(
                        "release_s", s.duck_params.release_s)),
                )
            if "tracks" in body:
                t = body["tracks"]
                if "voice_gain_db" in t:
                    s.voice.gain_db = float(t["voice_gain_db"])
                if "music_gain_db" in t:
                    s.music.gain_db = float(t["music_gain_db"])
                if "voice_start" in t:
                    s.voice.start = float(t["voice_start"])
                if "music_start" in t:
                    s.music.start = float(t["music_start"])
            if "manual" in body:
                s.manual = [
                    ManualRegion(float(m["start"]), float(m["end"]),
                                 str(m["kind"]), str(m.get("note", "")))
                    for m in body["manual"]
                ]
            self._preview_cache = None
        return self.state()

    # ------------------------------------------------------------
    def state(self) -> dict:
        with self.lock:
            s = self.session
            if s.voice is None:
                return {"loaded": False}
            result = render_mix(s)
            v, m = s.voice.audio, s.music.audio
            # 包络抽稀成 1200 点给画布
            env = result.envelope.gain_db
            k = max(1, env.shape[0] // 1200)
            env_points = [float(x) for x in env[::k]]
            return {
                "loaded": True,
                "sr": result.sr,
                "timeline_duration": result.duration,
                "tracks": {
                    "voice": {
                        "name": v.name,
                        "path": v.source_path,
                        "start": s.voice.start,
                        "duration": v.duration,
                        "gain_db": s.voice.gain_db,
                        "rms_db": rms_db(v.samples),
                        "peak_db": peak_db(v.samples),
                        "wave": waveform_peaks(v.samples),
                    },
                    "music": {
                        "name": m.name,
                        "path": m.source_path,
                        "start": s.music.start,
                        "duration": m.duration,
                        "gain_db": s.music.gain_db,
                        "rms_db": rms_db(m.samples),
                        "peak_db": peak_db(m.samples),
                        "wave": waveform_peaks(m.samples),
                    },
                },
                "vad": {
                    "sensitivity": s.vad_params.sensitivity,
                    "gap_ms": s.vad_params.gap_ms,
                    "threshold_db": result.vad_threshold_db,
                    "noise_floor_db": result.noise_floor_db,
                    "segments": [[a, b] for a, b in result.voice_segments],
                },
                "duck": {
                    "duck_db": s.duck_params.duck_db,
                    "lead_in_s": s.duck_params.lead_in_s,
                    "release_s": s.duck_params.release_s,
                    "auto_groups": list(map(list,
                                            result.envelope.auto_groups)),
                },
                "manual": [vars(x) for x in result.envelope.manual],
                "envelope_db": env_points,
                "envelope_buckets": len(env_points),
                "mix_peak_db": peak_db(result.mix),
                "headroom_gain_db": result.headroom_gain_db,
                "clipped": result.clipped,
            }

    def preview_wav(self) -> tuple[bytes, int]:
        """返回 (wav 字节, 采样率)。与 export 共用同一份缓存字节。"""
        with self.lock:
            if self._preview_cache is not None:
                return self._preview_cache
            result = render_mix(self.session)
            import io
            import wave
            pcm = np.clip(
                np.round(result.mix * 32767.0), -32768, 32767
            ).astype("<i2")
            buf = io.BytesIO()
            with wave.open(buf, "wb") as w:
                w.setnchannels(result.mix.shape[1])
                w.setsampwidth(2)
                w.setframerate(result.sr)
                w.writeframes(pcm.tobytes())
            data = buf.getvalue()
            self._preview_cache = (result.sr, data)
            return self._preview_cache

    def export(self, path: str) -> dict:
        sr, data = self.preview_wav()  # 同一份字节
        # data 是完整 WAV，直接落盘（write_audio 的不覆盖逻辑手工复用）
        from ducking_tool.audio_io import unique_path
        import os
        if os.path.exists(path):
            path = unique_path(path)
        os.makedirs(os.path.dirname(os.path.abspath(path)) or ".",
                    exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return {"path": path, "bytes": len(data), "sr": sr,
                "identical_to_preview": True}


STATE = AppState()


class Handler(BaseHTTPRequestHandler):
    server_version = "DuckingTool/1.0"

    def log_message(self, fmt: str, *args) -> None:  # 安静一点
        pass

    # ----------------------------------------------------------
    def _json(self, obj: dict, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_body(self) -> dict:
        n = int(self.headers.get("Content-Length", 0))
        if not n:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def _serve_file(self, rel: str, ctype: str) -> None:
        import os
        base = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        path = os.path.normpath(os.path.join(base, WEB_DIR, rel))
        web_root = os.path.normpath(os.path.join(base, WEB_DIR))
        if not path.startswith(web_root + os.sep) or not os.path.isfile(path):
            self.send_error(404)
            return
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ----------------------------------------------------------
    def do_GET(self) -> None:
        url = urlparse(self.path)
        if url.path in ("/", "/index.html"):
            self._serve_file("index.html", "text/html; charset=utf-8")
        elif url.path == "/app.js":
            self._serve_file("app.js", "application/javascript; charset=utf-8")
        elif url.path == "/app.css":
            self._serve_file("app.css", "text/css; charset=utf-8")
        elif url.path == "/api/state":
            self._json(STATE.state())
        elif url.path == "/api/preview":
            self._serve_wav_range()
        else:
            self.send_error(404)

    def do_POST(self) -> None:
        url = urlparse(self.path)
        try:
            body = self._read_body()
            if url.path == "/api/load":
                self._json(STATE.load(
                    body["voice_path"], body["music_path"],
                    float(body.get("voice_start", 0.0)),
                    float(body.get("music_start", 0.0))))
            elif url.path == "/api/generate":
                self._json(STATE.generate(
                    body.get("out_dir", "generated")))
            elif url.path == "/api/params":
                self._json(STATE.set_params(body))
            elif url.path == "/api/export":
                self._json(STATE.export(body["path"]))
            else:
                self.send_error(404)
        except (KeyError, ValueError, FileNotFoundError, RuntimeError) as e:
            self._json({"error": str(e)}, status=400)

    # ----------------------------------------------------------
    def _serve_wav_range(self) -> None:
        sr, data = STATE.preview_wav()
        total = len(data)
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes="):
            start_s, end_s = rng[6:].split("-")
            start = int(start_s)
            end = int(end_s) if end_s else total - 1
            end = min(end, total - 1)
            chunk = data[start:end + 1]
            self.send_response(206)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(chunk)))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range",
                             f"bytes {start}-{end}/{total}")
            self.end_headers()
            self.wfile.write(chunk)
        else:
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(total))
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            self.wfile.write(data)


def serve(host: str = "127.0.0.1", port: int = 8765) -> None:
    httpd = ThreadingHTTPServer((host, port), Handler)
    print(f"本地服务已启动: http://{host}:{port}  (Ctrl+C 退出)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()
    serve(args.host, args.port)
