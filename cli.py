"""命令行入口。

子命令：
  generate  生成程序测试音块
  detect    只跑 VAD，打印旁白段
  render    渲染成片 WAV（不覆盖已有文件）
  verify    成片自动核对
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ducking_tool.audio_io import load_audio, rms_db, write_audio
from ducking_tool.envelope import DuckParams, ManualRegion
from ducking_tool.render import Session, Track, render_mix
from ducking_tool.synth import generate_set
from ducking_tool.vad import VadParams
from verify_output import verify_session


def _build(args: argparse.Namespace) -> Session:
    voice = load_audio(args.voice, target_sr=24000)
    music = load_audio(args.music, target_sr=voice.sr)
    manual = [
        ManualRegion(float(a), float(b), kind)
        for kind, a, b in (m.split(":", 2) for m in (args.manual or []))
    ]
    return Session(
        voice=Track(voice, start=args.voice_start, gain_db=args.voice_gain),
        music=Track(music, start=args.music_start, gain_db=args.music_gain),
        vad_params=VadParams(args.sensitivity, args.gap_ms),
        duck_params=DuckParams(args.duck_db, args.lead_in, args.release),
        manual=manual,
    )


def _add_common(p: argparse.ArgumentParser) -> None:
    p.add_argument("--voice", required=True)
    p.add_argument("--music", required=True)
    p.add_argument("--sensitivity", type=float, default=60.0)
    p.add_argument("--gap-ms", type=float, default=250.0)
    p.add_argument("--duck-db", type=float, default=-18.0)
    p.add_argument("--lead-in", type=float, default=0.25)
    p.add_argument("--release", type=float, default=0.8)
    p.add_argument("--voice-start", type=float, default=0.0)
    p.add_argument("--music-start", type=float, default=0.0)
    p.add_argument("--voice-gain", type=float, default=0.0)
    p.add_argument("--music-gain", type=float, default=0.0)
    p.add_argument("--manual", action="append",
                   help="人工区域，格式 keep:12.0:13.5 或 duck:20:21（可多次）")


def main() -> None:
    ap = argparse.ArgumentParser(description="本地自动压低背景音乐工具")
    sub = ap.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("generate", help="生成程序测试音块")
    g.add_argument("out_dir")

    d = sub.add_parser("detect", help="检测旁白段并打印")
    _add_common(d)

    r = sub.add_parser("render", help="渲染成片")
    _add_common(r)
    r.add_argument("--out", required=True, help="输出文件（已存在则自动改名）")

    v = sub.add_parser("verify", help="成片自动核对")
    v.add_argument("--voice")
    v.add_argument("--music")
    v.add_argument("--synth", action="store_true")
    v.add_argument("--music-start", type=float, default=0.0)
    v.add_argument("--out-dir")

    args = ap.parse_args()

    if args.cmd == "generate":
        paths = generate_set(args.out_dir)
        print(json.dumps(paths, ensure_ascii=False, indent=2))
        return

    if args.cmd == "verify":
        if not args.synth and not (args.voice and args.music):
            ap.error("verify 需要 --synth 或 --voice/--music")
        if args.synth or not (args.voice and args.music):
            out_dir = args.out_dir or os.path.join(os.getcwd(), "generated")
            paths = generate_set(out_dir)
            args.voice, args.music = paths["voice_intermittent"], paths["music"]
        voice = load_audio(args.voice, target_sr=24000)
        music = load_audio(args.music, target_sr=voice.sr)
        session = Session(voice=Track(voice),
                          music=Track(music, start=args.music_start))
        report = verify_session(session)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        raise SystemExit(0 if report["passed"] else 1)

    session = _build(args)

    if args.cmd == "detect":
        res = render_mix(session)
        print(f"阈值 {res.vad_threshold_db:.1f}dBFS，"
              f"噪声本底 {res.noise_floor_db:.1f}dBFS，"
              f"共 {len(res.voice_segments)} 段：")
        for i, (s, e) in enumerate(res.voice_segments, 1):
            print(f"  {i:2d}. {s:7.3f} - {e:7.3f}  ({e - s:.3f}s)")
        print(f"旁白 RMS {rms_db(session.voice.audio.samples):.1f}dBFS，"
              f"音乐 RMS {rms_db(session.music.audio.samples):.1f}dBFS")
        return

    if args.cmd == "render":
        result = render_mix(session)
        actual = write_audio(result.mix, result.sr, args.out,
                             overwrite="rename")
        print(json.dumps({
            "out": actual,
            "duration_s": round(result.duration, 3),
            "segments": len(result.voice_segments),
            "auto_groups": len(result.envelope.auto_groups),
            "manual_regions": len(result.envelope.manual),
            "peak_dbfs": round(
                20 * __import__("numpy").log10(
                    max(float(__import__("numpy").max(abs(result.mix))),
                        1e-9)), 2),
            "headroom_gain_db": result.headroom_gain_db,
        }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
