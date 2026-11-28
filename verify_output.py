"""成片核对：对渲染结果做可量化的自动检查（需求 6）。

检查项：
1. 时长/留白规则：输出时长 == max(旁白结束, 音乐结束)；
2. 压低确实发生：旁白段内音乐电平比静音段低，且深度接近设定值；
3. 过渡连续无开关声：增益系数的逐毫秒变化率受限，不存在阶跃；
4. 短停顿不蹿升：短于恢复时长的间隙内，增益不会回到 0dB；
5. 峰值保护：输出峰值不超过 -1dBFS，无硬削波；
6. 预览即导出：同一参数渲染两次，混音字节逐字节相同。

用法：
  python verify_output.py --synth                # 用程序生成音块走全流程
  python verify_output.py --voice a.wav --music b.wav
"""

from __future__ import annotations

import argparse
import io
import json
import os
import sys
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import numpy as np

from ducking_tool.audio_io import load_audio, rms_db, write_wav
from ducking_tool.envelope import DuckParams, ManualRegion
from ducking_tool.render import Session, Track, render_mix
from ducking_tool.synth import generate_set
from ducking_tool.vad import VadParams

# 经验阈值：1ms 内增益系数变化不超过 0.02（约 0.17dB@0dB 附近），
# 远低于人耳可察觉的开关感。
MAX_GAIN_STEP_PER_MS = 0.02


def _wav_bytes(samples: np.ndarray, sr: int) -> bytes:
    buf = io.BytesIO()
    pcm = np.clip(np.round(samples * 32767.0), -32768, 32767).astype("<i2")
    with wave.open(buf, "wb") as w:
        w.setnchannels(samples.shape[1])
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def verify_session(session: Session) -> dict:
    """对一个完整会话执行全部核对，返回结构化报告。"""
    report: dict = {"checks": [], "passed": True}

    def check(name: str, ok: bool, detail: str) -> None:
        report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
        report["passed"] = report["passed"] and bool(ok)

    r1 = render_mix(session)
    sr = r1.sr
    voice_end = session.voice.start + session.voice.audio.duration
    music_end = session.music.start + session.music.audio.duration
    expected_dur = max(voice_end, music_end)

    # 1. 时长规则
    check(
        "时长=max(两轨结束点)，缺位补静音",
        abs(r1.duration - expected_dur) < 1.0 / sr,
        f"输出 {r1.duration:.3f}s，期望 {expected_dur:.3f}s",
    )

    # 2. 压低深度：对比语音段内/外的音乐电平（用包络换算）
    gain_db = r1.envelope.gain_db
    duck_p = session.duck_params or DuckParams()
    in_voice = np.zeros(gain_db.shape[0], dtype=bool)
    for s, e in r1.voice_segments:
        in_voice[int(s * sr):int(e * sr)] = True
    if in_voice.any():
        mean_duck = float(np.mean(gain_db[in_voice]))
        check(
            "旁白段内音乐被压低到设定幅度附近",
            mean_duck <= duck_p.duck_db + 3.0,
            f"段内平均增益 {mean_duck:.1f}dB，设定 {duck_p.duck_db:.1f}dB",
        )
    else:
        check("旁白段内音乐被压低到设定幅度附近", False, "未检测到旁白段")

    # 3. 过渡连续性：逐毫秒最大增益阶跃
    amp = r1.envelope.gain_amp[:, 0]
    step = max(1, sr // 1000)
    diffs = np.abs(np.diff(amp[::step]))
    max_step = float(np.max(diffs)) if diffs.size else 0.0
    check(
        "增益过渡连续，无开关阶跃",
        max_step <= MAX_GAIN_STEP_PER_MS,
        f"每毫秒最大增益变化 {max_step:.4f}（阈值 {MAX_GAIN_STEP_PER_MS}）",
    )

    # 4. 短停顿不蹿升：找语音段之间小于 release 的间隙
    segs = r1.voice_segments
    bad_gaps = []
    for (s1, e1), (s2, e2) in zip(segs[:-1], segs[1:]):
        gap = s2 - e1
        if gap < duck_p.release_s:
            mid = int(((e1 + s2) / 2) * sr)
            if 0 <= mid < gain_db.shape[0] and gain_db[mid] > -1.0:
                bad_gaps.append(round(gap, 3))
    check(
        "短于恢复时长的停顿内音乐不蹿回",
        not bad_gaps,
        "全部短停顿均保持压低" if not bad_gaps else f"蹿升间隙 {bad_gaps}",
    )

    # 5. 峰值保护
    peak = float(np.max(np.abs(r1.mix)))
    check(
        "输出峰值不超过 -1dBFS（无硬削波）",
        peak <= 10.0 ** (-1.0 / 20.0) + 1e-6,
        f"峰值 {20 * np.log10(max(peak, 1e-9)):.2f}dBFS"
        + (f"，自动衰减 {r1.headroom_gain_db:.1f}dB" if r1.clipped else ""),
    )

    # 6. 预览即导出：两次渲染字节一致
    r2 = render_mix(session)
    b1, b2 = _wav_bytes(r1.mix, sr), _wav_bytes(r2.mix, sr)
    check(
        "同一参数两次渲染逐字节一致（预览=导出）",
        b1 == b2 and np.array_equal(r1.mix, r2.mix),
        f"{len(b1)} 字节",
    )

    report["summary"] = {
        "duration_s": round(r1.duration, 3),
        "voice_segments": len(r1.voice_segments),
        "vad_threshold_db": round(r1.vad_threshold_db, 1),
        "peak_dbfs": round(20 * np.log10(max(peak, 1e-9)), 2),
        "auto_groups": len(r1.envelope.auto_groups),
        "manual_regions": len(r1.envelope.manual),
    }
    return report


def _build_session(voice_path: str, music_path: str,
                   music_start: float) -> Session:
    voice = load_audio(voice_path, target_sr=24000)
    music = load_audio(music_path, target_sr=voice.sr)
    return Session(
        voice=Track(voice, start=0.0),
        music=Track(music, start=music_start),
        vad_params=VadParams(sensitivity=60, gap_ms=250),
        duck_params=DuckParams(duck_db=-18, lead_in_s=0.25, release_s=0.8),
        manual=[],
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="成片自动核对")
    ap.add_argument("--voice", help="旁白音频")
    ap.add_argument("--music", help="背景音乐")
    ap.add_argument("--synth", action="store_true",
                    help="使用程序生成的测试音块")
    ap.add_argument("--music-start", type=float, default=0.0,
                    help="音乐在时间轴上的起点（验证留白规则）")
    ap.add_argument("--out-dir", default=None, help="导出目录（默认临时目录）")
    args = ap.parse_args()

    if args.synth or not (args.voice and args.music):
        out_dir = args.out_dir or os.path.join(os.getcwd(), "generated")
        paths = generate_set(out_dir)
        voice_path, music_path = paths["voice_intermittent"], paths["music"]
        print(f"[生成音块] {out_dir}")
    else:
        voice_path, music_path = args.voice, args.music

    session = _build_session(voice_path, music_path, args.music_start)
    report = verify_session(session)

    out_dir = args.out_dir or os.path.join(os.getcwd(), "exports")
    result = render_mix(session)
    out_path = write_wav(result.mix, result.sr,
                         os.path.join(out_dir, "verify_mix.wav"))
    report["export"] = out_path

    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("\n人工复核建议：")
    print("  1. 用任意播放器对照听 verify_mix.wav 与原始旁白，停顿处音乐应缓慢恢复；")
    print("  2. 在 DAW/编辑器里看 verify_mix.wav 波形，语音段处音乐应呈斜坡而非台阶；")
    print("  3. 导出文件再次导入本工具预览，时间轴应与之前完全重合。")
    raise SystemExit(0 if report["passed"] else 1)


if __name__ == "__main__":
    main()
