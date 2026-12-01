#!/bin/bash
# 生成质检样片：故意黑段 / 静止画面 / 静音 / 正常片尾留白 / 完全正常
# 用法: bash tools/make_samples.sh [输出目录]   （默认 samples/）
set -e
OUT="${1:-$(dirname "$0")/../samples}"
mkdir -p "$OUT"
V="size=640x360:rate=25"
COMMON="-c:v libx264 -pix_fmt yuv420p -c:a aac -y"

# 1. 3~6s 故意黑段（有声）
ffmpeg -f lavfi -i "testsrc2=$V:duration=3" \
       -f lavfi -i "color=black:$V:duration=3" \
       -f lavfi -i "testsrc2=$V:duration=4" \
       -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=10" \
       -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1[v];[3:a]aformat=channel_layouts=stereo[a]" \
       -map "[v]" -map "[a]" $COMMON "$OUT/sample_black.mp4"

# 2. 4~7s 静止画面（红色静帧，有声）
ffmpeg -f lavfi -i "testsrc2=$V:duration=4" \
       -f lavfi -i "color=red:$V:duration=3" \
       -f lavfi -i "testsrc2=$V:duration=4" \
       -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=11" \
       -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1[v];[3:a]aformat=channel_layouts=stereo[a]" \
       -map "[v]" -map "[a]" $COMMON "$OUT/sample_freeze.mp4"

# 3. 4~8s 静音（画面正常）
ffmpeg -f lavfi -i "testsrc2=$V:duration=12" \
       -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=4" \
       -f lavfi -i "anullsrc=sample_rate=44100:channel_layout=stereo:duration=4" \
       -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=4" \
       -filter_complex "[1:a]aformat=channel_layouts=stereo[a0];[3:a]aformat=channel_layouts=stereo[a2];[a0][2:a][a2]concat=n=3:v=0:a=1[a]" \
       -map 0:v -map "[a]" $COMMON "$OUT/sample_silence.mp4"

# 4. 8~10s 正常片尾留白（黑+静音，属允许范围，供人工标记用）
ffmpeg -f lavfi -i "testsrc2=$V:duration=8" \
       -f lavfi -i "color=black:$V:duration=2" \
       -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=8" \
       -f lavfi -i "anullsrc=sample_rate=44100:channel_layout=stereo:duration=2" \
       -filter_complex "[0:v][1:v]concat=n=2:v=1[v];[2:a]aformat=channel_layouts=stereo[a0];[a0][3:a]concat=n=2:v=0:a=1[a]" \
       -map "[v]" -map "[a]" $COMMON "$OUT/sample_tail_holdout.mp4"

# 5. 完全正常的片子（对照组）
ffmpeg -f lavfi -i "testsrc2=$V:duration=8" \
       -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=8" \
       -filter_complex "[1:a]aformat=channel_layouts=stereo[a]" \
       -map 0:v -map "[a]" $COMMON "$OUT/sample_clean.mp4"

echo "样片已生成到 $OUT"
