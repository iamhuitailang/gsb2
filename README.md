# pngfilt — PNG 逐行滤波器查看与重写工具

同一张 PNG 只换导出设置，落盘尺寸经常差好几倍，但**像素完全一样**——差异主要
来自每行滤波器（filter type）的选择和 deflate 压缩级别。本工具把这层拆开：

1. **逐行查看**源 PNG 每行实际用了哪种滤波器，并把扫描线还原成像素，生成
   一张「左图像 / 右逐行滤波器色带」的按行查看图；
2. **重写滤波器**：固定成 None/Sub/Up/Average/Paeth 之一，或按内容逐行自适应
   挑选（libpng 同款启发式），或沿用源文件选择；所有文件用**同一个 deflate
   级别**，只比实际落盘字节数，宽高、位深、颜色类型、附属 chunk 保持原样；
3. **独立回读验证**：每份产物同时经本工具自解析和 Pillow 独立解码，与源像素
   逐字节比对；
4. 自带**竖条、横向缓变、随机纹理**三张合成图的完整对比，能直接看到「残差更
   小的滤波器为什么反而压得更大」；
5. 导出逐行选择 CSV、压缩前/IDAT/落盘三级字节数与像素一致检查结果。范围外的
   图（隔行、非 8 位、调色板、带 alpha）单独提示并以退出码 2 结束，**原文件
   永不改动**。

## 支持范围

| 项 | 要求 |
|---|---|
| 颜色类型 | 灰度（0）或真彩色 RGB（2） |
| 位深 | 8 位 |
| 隔行 | 非隔行（interlace method 0） |
| 压缩/滤波方法 | PNG 标准方法 0 |

范围外的合法 PNG（Adam7 隔行、16 位、索引色、灰度+alpha、RGBA）会被明确
拒绝并保留原文件；签名错误、CRC 失败、解压长度不符等损坏情况按格式错误处理。

解析、五种滤波器、zlib 编解码全部用**标准库**实现；Pillow 只负责三件事：
合成夹具图、渲染诊断图、作为独立第三方库回读验证。

## 安装与运行

依赖：Python 3.11+（开发于 3.13）、Pillow、numpy 可选（本工具核心不依赖）。
无需安装，仓库根目录直接运行。处理来自不可信目录的图片时用 `-I` 隔离模式
（忽略当前目录与 PYTHONPATH，防止同目录恶意 `json.py` 之类被 import）：

```bash
# 测试
python3 -I run_tests.py -v

# 命令行（等价于 python3 -m pngfilt，薄包装负责在 -I 下补 sys.path）
python3 -I pngfilt_cli.py demo --out out
```

## 命令

```bash
# 逐行查看：终端表格 + 逐行 CSV + 按行查看图
python3 pngfilt_cli.py inspect input.png --out out [--max-rows 20] [--dump]

# 单策略重写并验证（strategy: none/sub/up/average/paeth/adaptive/original）
python3 pngfilt_cli.py rewrite input.png --strategy adaptive --level 6 --out out

# 全部 7 种策略同级别对比，含残差统计与文字解读
python3 pngfilt_cli.py benchmark input.png --level 6 --out out

# 生成竖条/横向缓变/随机纹理并对每张图跑完整流程
python3 pngfilt_cli.py synth --out out [--level 6]
python3 pngfilt_cli.py demo  --out out   # 等价 synth，额外产出逐行视图与 CSV
```

产物命名：`<base>.<strategy>.z<level>.png`；benchmark 每个图一个独立目录，
内含 7 个重写文件、`<base>.rows.csv` 与 `<base>.rowview.png`。

## 五种滤波器与边界规则

每行开头 1 个字节给出该行的滤波器编号，预测器只引用**同一颜色分量**的邻域：

| 编号 | 名称 | 预测值 |
|---|---|---|
| 0 | None | 0（不预测） |
| 1 | Sub | 左邻 `a` |
| 2 | Up | 上邻 `b` |
| 3 | Average | `floor((a+b)/2)` |
| 4 | Paeth | Paeth(a,b,c)，在左/上/左上中按规范平局规则挑选 |

边界规则（PNG 规范 9.2，已在测试中逐条覆盖）：

- **首行没有上一行**：`b = c = 0`，因此首行 Up 等价 None、Average/Paeth 退化
  成只看左邻；
- **每行开头 bpp 个字节没有左邻**：`a = c = 0`。bpp 是每像素字节数（灰度 1、
  RGB 3），保证 RGB 的 R 分量只会引用左侧像素的 R，不会跨通道错位；
- 所有加减在字节域 mod 256 闭合。

## 自适应策略

`adaptive` 对每行分别计算五种滤波器的残差，选**有符号绝对值之和最小**的一行
（libpng 的经典启发式：残差字节按 int8 解释，200 视为 -56）。它是局部贪心，
不保证全局 deflate 最优——每行独立决策忽略了跨行重复模式，而且每行那 1 个
filter 选择字节本身也是压缩输入。benchmark 报告会同时给出每种滤波器在整张图
上的平均绝对残差、零残差占比与绝对值总和，用来解释自适应为何会失准。

## 三张合成图说明了什么（z6 实测）

| 图 | 最省 | 最大 | 关键现象 |
|---|---|---|---|
| 竖条（96×96，8px 黑白条） | None 120 B | Average 130 B | 整图只有两种高度重复的行，LZ77 直接回填整行；预测器之间差距很小，Average 反而制造大残差 |
| 横向缓变（每行一致的线性渐变） | Sub 124 B | Up 251 B | **Up 的残差绝对值总和只有 Sub 的 1/4，落盘却大 2 倍**：Sub 每行产出同一个常量字节（整段可回填），Up 是 99% 零 + 首行一条完整渐变（稀疏小残差但重复度低） |
| 随机纹理 | 全部 9380 B | — | 五种滤波器残差统计几乎相同、零残差≈0，像素间没有可利用的相关性，落盘完全一致 |

核心结论：**deflate（LZ77+Huffman）奖励高频重复的字节模式，而不是幅度小的
残差。** 滤波器把像素「变小」≠ 变得「可重复」，这就是只看残差代价的逐行
启发式会选错、以及某个选择在特定图上反而更大的根因。

## 导出与检查

- 逐行 CSV：行号、滤波器编号与名称、每行前 12 个还原像素（`--dump` 导出全部，
  RGB 按 `pxN_r/pxN_g/pxN_b` 展开）；
- 三级字节数：滤波后未压缩（所有策略恒定相等）、IDAT 压缩载荷、实际落盘；
- 像素一致检查：本工具自解析 + Pillow 独立回读双重逐字节比对，并校验输出
  IHDR 的宽高/位深/颜色类型与输入一致；任一项失败命令返回非零退出码。

## 代码结构

```
pngfilt/
  png_io.py    chunk/IHDR/IDAT 解析、CRC 校验、范围检查、PNG 写出（标准库）
  filters.py   五种滤波器正向/反向、Paeth、边界规则、自适应选择、残差统计
  analyze.py   像素还原、逐行终端表格、CSV
  visualize.py 按行诊断图（色盲安全分类色，图例折行，CJK 字体回退）
  rewrite.py   策略解析、重写落盘、双重回读验证、benchmark
  report.py    尺寸对比表与「为何反而更大」的自动解读
  synth.py     三张合成图（Pillow 仅在此处和 visualize/verify 中使用）
  cli.py       inspect / rewrite / benchmark / synth / demo 子命令
tests/         17 个 unittest：边界规则、mod256 闭合、往返、独立回读、
               范围外拒绝且原文件保留、附属 chunk 透传、合成图结论
pngfilt_cli.py  -I 友好的命令行薄包装
run_tests.py    -I 友好的测试入口
```

## 已知边界

- 纯 Python 逐字节实现，面向小图与教学分析；百万像素级图片建议先裁剪；
- 源文件的 deflate 级别无法从 PNG 反推，报告里源文件只作尺寸参照，重写文件
  之间才是严格同级别对比；
- Pillow 12 的 PNG 写入器不支持 Adam7 隔行输出，隔行测夹具由本仓库自带的最
  小编码器生成（见 `tests/test_pngfilt.py` 的 `_encode_png`）。
