# graynoise — 灰阶板跨帧噪声对照分析

本机读数工具: 读入两组(或多组)同机位、同尺寸的灰度图, 在多个灰块采样框内
计算不同亮度下的跨帧均值与波动, 把**随亮度增长的噪声**和**暗部底噪**分开
报告并拟合简化关系, 同时标出接近饱和或发生帧间位移的不可信样本。

## 解决的问题

- 同一张图里的缓慢底色变化(镜头暗角、照明渐晕)不是噪声: 每个采样框内先
  拟合低阶多项式曲面(常数/平面/二次)并扣除, 只对残差统计空间颗粒;
- 噪声拆成两个分量, 模型为 **σ² = floor + slope × μ**:
  - `floor`(截距): 暗部底噪, 与亮度无关的读出/量化噪声;
  - `slope`(斜率): 随亮度增长的波动(光子散粒噪声类贡献);
- 质检两类不可信样本:
  - 接近饱和/削顶的灰块(高位像素占比超阈值), 该块统计标记不可信;
  - 某一帧整体挪位(FFT 相位相关, 亚像素), 该帧所有块排除;
- 支持手动排除指定帧或指定灰块后重算, 每次运行写入**全新的时间戳目录**,
  并复制本次实际使用的配置, 旧结果不会混入新文件。

## 环境依赖

Python 3.10+, 仅依赖 numpy / matplotlib / pillow:

```bash
python3 -m pip install numpy matplotlib pillow
```

## 一分钟自检(合成数据, 固定随机种子)

```bash
# 端到端: 生成两组已知规律的合成板 -> 分析 -> 与真值核对, 全通过退出码 0
python3 -m graynoise.cli verify --synthetic-dir ./demo_synth
```

合成数据的已知规律(`demo_synth/synth_truth.json`):

- 两组 11 级灰块标称灰度完全一致, 平均灰度相同;
- 暗部底噪相同(σ₀ = 12 灰度级);
- 亮部噪声增长率不同: 组 B 斜率是组 A 的 4 倍;
- 组 B 第 7 帧(`frame_06.png`)整体右移 1 像素;
- 最亮灰块 `patch_10`(64800/65535)加噪后削顶, 接近饱和。

自检核对: 估计斜率方向(B>A)、底噪与斜率的拟合偏差、R²、1px 位移检出、
饱和块检出, 结果写入运行目录下的 `verify_report.json`。

也可以只生成合成数据, 再手动分析:

```bash
python3 -m graynoise.cli synth --out ./demo_synth
python3 -m graynoise.cli analyze --config ./demo_synth/synth_config.json
```

## 真实图组分析

准备配置 JSON(字段见 `config.example.json`):

```json
{
  "patches": [
    {"name": "patch_00", "x0": 40, "y0": 40, "x1": 140, "y1": 220, "nominal": 2500}
  ],
  "groups": [
    {"name": "A_细颗粒", "image_dir": "/path/to/scan_a", "pattern": "*.png"},
    {"name": "B_亮部噪", "image_dir": "/path/to/scan_b", "pattern": "*.png"}
  ],
  "exclusions": {"frames": ["shot_07.png"], "patches": []},
  "shading_degree": 1,
  "sat_level": 64500,
  "sat_frac": 0.01,
  "shift_tol": 0.5,
  "output_root": "runs"
}
```

```bash
python3 -m graynoise.cli analyze --config my_config.json
```

### 配置字段说明

| 字段 | 含义 |
|---|---|
| `patches[].x0/y0/x1/y1` | 采样框像素坐标, 左闭右开; 多框任意选取 |
| `patches[].nominal` | 标称灰阶, 可选; 填了才报告灰度偏差 |
| `groups[].pattern` | 目录内匹配模式, 支持 png/tif/bmp/jpg |
| `exclusions.frames` | 按文件名子串匹配排除帧, 如 `["shot_07"]` |
| `exclusions.patches` | 按名称排除整个灰块 |
| `shading_degree` | 底色曲面阶数: 0=只减均值, 1=平面(默认), 2=二次曲面 |
| `sat_level` / `sat_frac` | 块内 ≥ `sat_level` 的像素占比 ≥ `sat_frac` 即判饱和 |
| `shift_tol` | 帧间位移阈值(像素), 超过则该帧不可信 |
| `output_root` | 运行目录的根目录 |

排除后重算: 改配置里的 `exclusions`(或采样框)后再次 `analyze`, 会生成
新的 `runs/run_YYYYmmdd_HHMMSS/` 目录; 旧目录只读保留。

## 运行目录产物

| 文件 | 内容 |
|---|---|
| `config_used.json` | 本次实际使用的配置(含排除项), 随结果一起存档 |
| `run_manifest.json` | 输入文件清单、时间、版本、排除明细 |
| `patches_overview.png` | 各组首帧 + 采样框, 红框标注不可信块与位移帧 |
| `noise_curve.png` | 方差/标准差-亮度散点与拟合线; 截距虚线即暗部底噪 |
| `deviations.png` | 各灰块相对标称值的偏差(%)与有效样本数 n |
| `summary_<组名>.csv` | 每块: 均值、帧间波动、空间颗粒、综合 σ、偏差、样本数、可信标记、原因 |
| `per_frame_records.csv` | 逐帧逐块原始统计点(含未去底色 raw_std 与底色极差对照) |
| `shifts.csv` | 每帧位移 (dy, dx)、峰强度、是否超限 |
| `saturation.csv` | 每帧每块高/低裁切像素占比与极值 |
| `noise_fit.json` | 每组拟合参数 floor/slope/R²/残差 |
| `verify_report.json` | 仅 `verify` 子命令: 与合成真值的逐项核对结论 |

## 统计口径

- 单帧单块: 块均值 μ; 去底色残差标准差 `spatial_std`; 同时给出未去底色的
  `raw_std` 和底色极差 `shading_span`, 可直接核对底色是否被隔离;
- 跨帧单块: `temporal_std` = 各帧块均值的标准差; 空间方差按帧合并;
  综合波动 `total_std = sqrt(temporal² + spatial²)`;
- 拟合在**方差-均值**空间做最小二乘(散粒噪声本身就是方差线性), 报告时
  换算回标准差; 只用可信且帧数 ≥2 的块参与拟合。

## 测试

```bash
python3 -m unittest discover -s tests -v
```

## 安全说明

分析外部来源的图像目录时, 建议用隔离模式运行, 避免目录内被植入的同名
Python 模块被导入。注意 `-I` 会把当前目录移出 `sys.path` 且屏蔽
`PYTHONPATH`, 因此需在命令内显式追加仓库根目录(隔离本身仍然生效,
环境变量与用户 site 包均不会加载):

```bash
python3 -I -c "import sys; sys.path.insert(0, '/path/to/repo'); \
from graynoise.cli import main; raise SystemExit(main(['analyze', '--config', '/path/to/config.json']))"
```
