# starstack — 本地夜景叠帧(星轨)工具

只依赖 **numpy + Pillow** 的纯本地工具: 把一串夜景小图按"变亮(最大值)"
叠成星轨, 支持对个别帧的杂线(亮线)做**逐帧、逐像素**排除, 并产出
可反查实际输入帧的来源图和来源表。所有演示素材(移动星点、弧线轨迹、
亮线)都由程序画出, 不引用外部图片。

## 设计要点

### 叠帧规则

- **变亮混合 (lighten / maximum)**: 输出像素取该位置所有"可用帧"亮度
  的最大值, 即常见的最大值叠星轨。
- **平局规则(公开来源)**: 多帧亮度相同且同为最大时, 采用 NumPy
  [`numpy.argmax`](https://numpy.org/doc/stable/reference/generated/numpy.argmax.html)
  文档规定的 **first occurrence(第一次出现)规则**——最早的帧胜出。
  实现上不调用 argmax, 而是按帧顺序做**严格大于**的就地更新
  (`v > best` 才覆盖来源), 把规则写成显式代码。该规则字符串同时写进
  工程文件和每次叠帧的 `manifest.json`。
- **全部帧都不可用**: 输出取 `fill_value`(默认 0), 来源索引记 `-1`,
  并在独立的**缺失图** `missing.png` 里标白。

### 排除区只影响"当前帧 × 当前像素"

排除区挂在具体帧上: 帧 A 的某像素被排除, 只让它在该像素失去资格,
其它帧同一位置照常参与。支持两种区域(可混用):

- 矩形 `{"type": "rect", "xy": [x0, y0, x1, y1]}`, 半开区间;
- 像素集合 `{"type": "pixels", "points": [[x, y], ...]}`,
  精确到亮线经过的像素——框选整片矩形会顺带压暗框内星点峰值、
  把星轨弄断, 精确像素模式只剥夺线像素本身, 框内其余星点照常参与。

> **线星重合的信息上限**: 亮线在单通道画面里是覆盖性的——当它在某帧
> 恰好扫过一个真实星点时, 该帧该像素只剩线的亮度, 底层星点值无法从
> 单帧恢复。排除该线像素后由其它帧的次佳值补位, 会留下一个很小的
> 亮度差(演示场景里 1 个像素、差 6)。这不是遮罩画错:`verify` 把它
> 归为**遮罩内残差**如实报告, 而**遮罩外必须逐像素等于真值**。

### 可复现与可反查

工程 JSON 保存帧名单(有序)和每帧排除区; `stack` 导出的 manifest 记录
每帧 SHA-256、排除区和平局规则。同一份工程重跑得到字节一致的叠图与
来源图(有测试覆盖)。`provenance.csv` 是逐像素来源表, 任取坏点都能
查回它实际来自哪一个输入帧。

## 命令一览

```bash
# 0. 程序化造测试场景: 弧线移动的星点 + 两条突然出现的亮线
python -m starstack.cli synth -o workspace/demo_scene
#   frames/ 含亮线输入; clean/ 不带亮线; truth_stack.png 干净真值叠图

# 1. 读图建工程(三选一: glob / 顺序表 / 直接给路径)
python -m starstack.cli init -p proj.json --glob 'demo_scene/frames/f*.png'
python -m starstack.cli init -p proj.json --list frame_order.txt   # 每行一帧, # 注释
python -m starstack.cli init -p proj.json demo_scene/frames/f000.png ...

# 逐张查看 / 逐帧亮部累积(看每一帧带来多少新高亮) / 单像素反查贡献帧
python -m starstack.cli view -p proj.json -i 12 -o view_f12.png
python -m starstack.cli accumulate -p proj.json --save-each acc_steps
python -m starstack.cli query -p proj.json -x 80 -y 28

# 2. 逐帧排除: 精确像素(推荐)或手工矩形, 只影响指定帧
python -m starstack.cli mask add -p proj.json --from-meta demo_scene/meta.json
python -m starstack.cli mask add -p proj.json -f 12 -r 26,21,146,36
python -m starstack.cli mask list  -p proj.json
python -m starstack.cli mask clear -p proj.json -f 12

# 3. 叠帧: stack.png / source.png / missing.png / provenance.csv / manifest.json
python -m starstack.cli stack -p proj.json -o out

# 4. 与干净真值核对: 遮罩内残差、遮罩外误改、来源一致性、缺失像素
python -m starstack.cli verify -p proj.json \
    --truth demo_scene/truth_stack.png \
    --truth-source demo_scene/truth_source.npy \
    --report report.json --diff-png diff.png
# verify 只在"遮罩外有差异/来源不一致"时返回非零; 遮罩内线星重合的
# 小残差会打印提示但不算失败, 可直接进脚本做门禁
```

`verify` 报告字段:

| 字段 | 含义 |
| --- | --- |
| `inside_residual_max/mean/pixels` | 遮罩区内与真值的差异; 仅线星重合处可能非零 |
| `outside_max_diff` | 遮罩区外最大差异, 线外零误改时必须为 0(非零=遮罩画小或误改) |
| `source_mismatch` | 遮罩区外来源索引与真值不一致的像素数, 必须为 0 |
| `exact_match_ratio` | 逐像素完全相等的比例(线星重合像素除外应全相等) |
| `missing_pixels` | 所有帧都不可用的像素数 |

## 输出文件

| 文件 | 内容 |
| --- | --- |
| `stack.png` | 变亮叠帧结果(灰度) |
| `source.png` | 每像素来源帧索引的彩色编码图(每帧一个确定色相; 红色=无可用帧) |
| `missing.png` | 缺失图: 所有帧都不可用的像素标白 |
| `provenance.csv` | `y,x,frame_index,frame_file,brightness` 逐像素来源表 |
| `manifest.json` | 平局规则、每帧路径与 SHA-256、排除区、输出清单 |

## 代码结构

```
starstack/
  stack.py      变亮叠帧 + first-occurrence 平局规则 + 缺失标记
  geometry.py   半开矩形、混合区域栅格化、Bresenham 直线
  synth.py      程序化合成: 弧线星点(高斯 PSF) + 两条 Bresenham 亮线 + 干净真值
  project.py    工程 JSON: 有序帧名单 + 每帧排除区
  io_utils.py   灰度读写、来源图着色、provenance CSV、SHA-256
  verify.py     遮罩内残差 / 遮罩外误改 / 来源一致性核对
  cli.py        命令行入口
tests/          pytest 单元与端到端测试(20 个)
```

## 测试

```bash
python3 -I -m pytest tests/ -q
```

端到端测试覆盖: 合成场景与亮线像素精确一致、未遮罩可测出污染、
精确遮罩后线外零误改且外部来源一致、线星重合残差被如实度量、
矩形遮罩更粗的对照、全帧排除产生缺失图、同工程重跑字节一致、
坏点可反查输入帧。
