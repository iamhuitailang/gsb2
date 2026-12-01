# bedfill —— 本地双声道 WAV 底声补缝试验

剪访谈草稿删掉几句后，留下的短截如果直接变静音会很突兀。这个小工具用
**自己合成的双声道 WAV** 做一套可重复的"底声补缝"试验：

- 指定要替换的话音区段（样本帧下标），再指定几段可拿来补的底声参考；
- 补进去的长度**严格等于替换区样本数**，后面的音频一帧不挪；底声左右声道
  按同一组源帧成对拷贝，立体声关系原样保留；
- 参考不够长时按 `repeat_ref`（单段循环）或 `concat_refs`（多段拼接、可循环）
  取材，**每一段来源区间、每一次重复/拼接落点**都写进 `*_usage.json`；
- 两端衔接时长（毫秒）可调；交叉淡化只在**替换区内部**完成，替换区外的样本
  一个都不改——两个替换区只隔几十个样本时，中间未选中的讲话能逐样本比对一致；
- 输出换好底声的 WAV、usage/diff 报告、中文 Markdown 报告、补前/补后/零填
  试听片段，以及近距间隔的逐样本 CSV；
- 自带一键演示与校验，六条需求都有对应的自动化检查。

纯 Python + numpy + 标准库 `wave`，不联网、不依赖外部音频。

## 快速开始

```bash
pip install -r requirements.txt        # 只有 numpy
python -m bedfill.cli demo --out artifacts/demo
```

`demo` 会依次：合成素材 → 生成三份规格 → 补缝并写全部报告/试听片段 →
导出 48 帧间隔逐样本 CSV → 跑全部校验，最后打印 `✅/❌` 清单。
全部通过时退出码为 0（CI 可直接用）。

单独跑校验：

```bash
python -m bedfill.cli verify --dir artifacts/demo
```

跑测试：

```bash
python -m pytest tests/ -q
```

## 试听

每个替换区都在 `artifacts/demo/audition/<输出名>/` 下生成三个片段
（前后各留 120 ms 上下文）：

- `<区域id>__[起-止]__before.wav` —— 补之前的原片段；
- `<区域id>__[起-止]__after.wav`   —— 补底声之后；
- `<区域id>__[起-止]__zerofill.wav` —— 直接填零的对照（能听出为什么突兀）。

macOS 上可以直接用 afplay 顺序 A/B 试听：

```bash
python -m bedfill.cli listen \
  --spec artifacts/demo/first_only_spec.json \
  --region speech_1 --play
```

不加 `--play` 只打印片段路径；也可以把 `artifacts/demo/wind_interview.wav`、
`wind_interview_fill_first.wav`、`close_gap_filled.wav` 拖进任意播放器/
音频编辑器对比。

## 演示素材布局（全部由固定种子合成）

`artifacts/demo/manifest.json` 记录精确样本布局：

| 文件 | 内容 |
|---|---|
| `wind_interview.wav` | 3.0 s / 44.1 kHz 双声道：立体声低风声（布朗噪声+低通风鸣+阵风，左右独立）+ 两段模拟说话（谐波声源+共振峰+音节包络） |
| `bed_wind.wav` | 2.0 s 纯立体声底声（长参考） |
| `bed_wind_short.wav` | 0.36 s（16000 帧）短底声，用来演示参考不够长时的循环重复 |
| `close_gap.wav` | 1.6 s：连续模拟说话上开两个替换区 `gap_A=[29300,30000)`、`gap_B=[30048,30748)`，中间 `[30000,30048)` 恰好 **48 帧**未选中讲话 |
| `*_filled.wav` / `*_zerofill.wav` | 补底声结果 / 同区直接填零对照 |
| `*_usage.json` / `*_diff.json` / `*_report.md` | 参考区间映射、重复落点、改动游程、三版接缝跳变 |
| `*_comparison.png` | 总览+分区放大波形对比图（装了 matplotlib 才生成） |
| `close_gap_gap_compare.csv` | 中间 48 帧逐样本原值/补后值/是否一致 |
| `close_gap_gap48_compare.png` | 48 个保护帧左右声道逐点叠加图（两线重合即完全一致） |
| `audition/<输出名>/*.wav` | 每个区域的 before / after / zerofill 试听片段 |
| `verify_report.json` | 23 项自动检查的通过情况 |

三份规格：

- `demo_spec.json`：两段都补。`speech_1`（约 4 万帧）用 16000 帧短参考
  `repeat_ref` 循环 3 段（重复落点在偏移 16000、32000）；`speech_2`
  用 `wind_head + wind_gap` 两段 `concat_refs` 并循环；
- `first_only_spec.json`：**只补第一段**，对应需求 5 的长度/第二段位置对照；
- `close_gap_spec.json`：近距双区对照，对应需求 6。

## 规格怎么写（换成你自己的录音）

把任意 16-bit 双声道 WAV 放进目录，写一个 JSON：

```json
{
  "source": "my_interview.wav",
  "sample_rate": 44100,
  "fade_in_ms": 20,
  "fade_out_ms": 25,
  "output": "my_interview_bed.wav",
  "refs": {
    "room_a": {"file": "my_interview.wav", "start": 88200, "end": 132300},
    "room_b": {"file": "room_tone.wav", "start": 0, "end": 44100}
  },
  "regions": [
    {
      "id": "sentence_3",
      "start": 123456,
      "end": 128000,
      "fade_in_ms": 15,
      "fade_out_ms": 30,
      "material": {"mode": "repeat_ref", "ref_id": "room_b"}
    },
    {
      "id": "sentence_7",
      "start": 200000,
      "end": 204000,
      "material": {"mode": "concat_refs",
                   "ref_ids": ["room_a", "room_b"], "loop": true}
    }
  ]
}
```

然后：

```bash
python -m bedfill.cli fill --spec /path/to/spec.json
```

- 样本下标是帧序号（一帧 = 左右各一个样本），区间左闭右开；
- `refs` 的 `file` 可以指向任意 WAV（相对规格文件目录或绝对路径），
  采样率需与主录音一致（本试验不做实时重采样）；
- `fade_in_ms / fade_out_ms` 可写在规格顶层做默认值，也可在每个 region
  单独覆盖；淡化样本数会按区长自动收敛，保证两端淡化之和不超过区长；
- 替换区必须互不相交（重叠会直接报错）；区与区之间留多少未选样本都行。

## 补缝算法与"为什么不会盖到中间的讲话"

1. **长度钉死**：计划器按 `end - start` 生成恰好 L 帧的底声；输出数组与
   输入等长，替换是"原位换料"，不存在插入/删除，后面的音频位置不变。
2. **改动严格收口在区内**：输出先复制原 int16 数组，所有混合只写
   `[start, end)`。因此数学上（并经 `np.array_equal` 验证）区外每个样本
   与原文件完全相同——近距两区中间的 48 帧自然逐样本一致。
3. **两端区内交叉淡化**：左端 `fi` 帧用余弦 S 曲线把"区内原音边缘"与
   底声互混（底声增益 0→1），右端 `fo` 帧反向（1→0）。曲线端点权重恰好
   为 0/1，所以名义接缝 `cut-1/cut` 处的样本被钉回原值，不引入额外硬跳；
   淡化时长就是你调的"两端衔接时间"，调小则替换更干净、调大则衔接更软。
   设成 0 可以听到纯硬接的效果做对比。
4. **立体声成对拷贝**：每条 piece 都是 `ref[ref_start:ref_end]` 整段
   `(N,2)` 切片拷到目标位置，L/R 用同一组源帧、同一权重，不会出现
   左右独立循环或错位。
5. **可审计取材**：`*_usage.json` 里每个 piece 记录 `ref_id/ref_path/
   ref_start/ref_end/dest_start/dest_end/pass_index/kind`；
   `restart_and_join_positions` 列出每次重复/拼接/循环在输出 WAV 中的
   绝对帧位置和秒数。

## 产物与需求对照

| 需求 | 落地位置 / 验证 |
|---|---|
| 1. 指定替换区+几段底声，补前补后可试听 | `spec.json`；`audition/*__before/after/zerofill.wav`；`cli listen --play` |
| 2. 长度按样本数、不动后面、保左右关系；拼接/重复位置可查 | `bedfill/planner.py`；`*_usage.json` 的 pieces 与落点；`verify` 的 `usage_mapping_*` 检查（纯底声中段与参考逐帧一致） |
| 3. 两端衔接时间可调；近区不覆盖中间未选讲话 | `spec.fade_*_ms` + `clamp_fades`；`test_extreme_fade_never_spills_outside_regions`；`req6_all_outside_regions_identical` |
| 4. 输出换底声 WAV + 每处参考区间；对比可见改动位置与接缝跳变 | `*_filled.wav`、`*_usage.json`、`*_diff.json`、`*_report.md`；diff 含 allowed/actual 改动游程与原/补/零填三版接缝跳变 |
| 5. 风+两段说话样例；删第一段后总样本数与第二段开头照旧；接缝比填零平顺 | `synth.py` 生成；`first_only_spec.json` → `wind_interview_fill_first.wav`；检查 `req5_length_unchanged`、`req5_second_speech_identical`、`req5_seam_smoother_than_zero` |
| 6. 近距双区隔几十个样本；中间样本逐个比对完全一样 | `close_gap.wav`（48 帧间隔）；`close_gap_gap_compare.csv` 逐帧；检查 `req6_gap48_sample_exact`、`req6_gap_csv_per_sample` |

## 代码结构

```
bedfill/
  wavio.py     WAV 读写 (int16, 双声道)
  synth.py     确定性合成风/说话/对照素材
  spec.py      规格 JSON 模型、校验、淡化收敛
  planner.py   取材映射 (repeat_ref / concat_refs) 与 Piece/Boundary
  filler.py    区内交叉淡化、填零基线、usage/diff 报告数据
  metrics.py   改动游程、接缝跳变
  report.py    JSON/Markdown 报告、试听片段、逐样本 CSV
  verify.py    六条需求的端到端检查
  pipeline.py  demo 编排
  cli.py       命令行
tests/test_bedfill.py   单元/属性/端到端测试
artifacts/demo/         运行 demo 后生成的全部素材与报告 (可随时删除重建)
```

## 实测结果 (本机 Python 3.13 + numpy 2.5 + matplotlib 3.11)

`python -m bedfill.cli demo` 的 23 项校验全部通过, `python -m pytest tests/`
的 16 个测试全部通过。关键数字 (每次用固定种子重建, 结果可复现):

- **长度与位置 (需求 5)**: 主录音 132300 帧 (3.0 s @44.1 kHz), 只补第一段后
  输出仍是 132300 帧; 第二段替换区 `[71451, 108573)` (37122 帧) 在
  `wind_interview_fill_first.wav` 中与原文件**逐样本相同**; 第一段区外
  91828 帧全部不变。
- **接缝平顺度 (需求 5)**: 第一段 `speech_1=[14918,55390)` (40472 帧),
  两端实际淡化 970 / 1499 样本 (请求 22 / 34 ms)。名义接缝相邻帧最大跳变
  (int16 量程, 两声道取大):

  | 接缝 | 原文件 | 补底声 | 直接填零 |
  |---|---|---|---|
  | 左 cut=14918 | 769 | **769** | 21946 |
  | 右 cut=55390 | 362 | **362** | 24534 |

  补底声在名义接缝处不引入额外跳变 (端点钉回原样本), 相对零填的硬跳小约
  **28 倍 / 68 倍**; 交叉淡化在区内把话音边缘与风声平滑互混。
- **取材与重复 (需求 2)**: `speech_1` 用 16000 帧短参考 `bed_wind_short.wav`
  循环铺满 40472 帧, 拆成 3 个 piece: `[0,16000)`、`[0,16000)`、`[0,8472)`
  → 目标 `[0,16000)`、`[16000,32000)`、`[32000,40472)`; 重复落点在输出
  绝对帧 **30918 (0.7011 s)** 与 **46918 (1.0639 s)**。`speech_2` 用
  `wind_head(10000) + wind_gap(11500)` 拼接, 总长 21500 < 目标 37122,
  按 `loop=true` 循环, 4 个 piece 的拼接/循环落点 81451 / 92951 / 102951
  全部记录在案。
- **近距对照 (需求 6)**: 两个替换区 `gap_A=[29300,30000)`、
  `gap_B=[30048,30748)`, 中间保护间隔 `[30000,30048)` 恰好 48 帧;
  导出后这 48 帧左右声道与原文件**逐帧差异 = 0**
  (`close_gap_gap_compare.csv` 48 行全部 `identical=true`,
  `close_gap_gap48_compare.png` 两线重合); 全文件实际改动游程只有
  `[29301,29998)` 与 `[30051,30745)`, 完全收在 A/B 区内。

## 复现实验结果

```bash
python -m bedfill.cli demo --out artifacts/demo     # 生成 + 补缝 + 23 项校验
python -m pytest tests/ -q                          # 16 个单元/属性/端到端测试
python -m bedfill.cli verify --dir artifacts/demo    # 只跑校验, 失败时退出码 1
```

校验明细见 `artifacts/demo/verify_report.json`; 每处接缝数值见
`artifacts/demo/*_diff.json` 与 `*_report.md`; 波形对比见
`*_comparison.png`。
