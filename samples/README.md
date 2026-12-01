# 样片说明

由 `bash tools/make_samples.sh` 生成，均为 640×360 / 25fps / 立体声，用于复查检测准确性。

| 文件 | 内容 | 预期检出 |
|---|---|---|
| `sample_black.mp4` | 0–3s 正常，3–6s 故意黑段，6–10s 正常，全程有声 | 黑屏 3–6s（黑段同时会被判为静止帧） |
| `sample_freeze.mp4` | 0–4s 正常，4–7s 红色静帧，7–11s 正常 | 静止 4–7s |
| `sample_silence.mp4` | 画面全程正常，4–8s 静音 | 静音 4–8s |
| `sample_tail_holdout.mp4` | 0–8s 正常，8–10s 黑+静音（**正常片尾留白**，应在界面中标记为允许） | 黑屏/静止/静音 8–10s，标记允许后移出待处理列表 |
| `sample_clean.mp4` | 全程正常的对照组 | 无异常 |

精确到帧的预期区间见 `expected.json`，可用以下命令复查：

```bash
python3 tools/check_samples.py
```
