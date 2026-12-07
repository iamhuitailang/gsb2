"""生成预览图与数值核对, 输出到 tmp_preview/ (gitignore 已忽略 tmp/)。"""

import os

import numpy as np
from PIL import Image

from cmyk_preview import core, sample, view

OUT = "tmp_preview"
os.makedirs(OUT, exist_ok=True)


def save(rgb, name, scale=2):
    Image.fromarray(rgb).resize(
        (rgb.shape[1] * scale, rgb.shape[0] * scale), Image.Resampling.NEAREST
    ).save(os.path.join(OUT, name))


s = sample.build_sample()
p = s.plates
no_protect = np.zeros(p.shape[1:], bool)

print("=== 锚点原始值 ===")
for name, (x, y) in s.anchors.items():
    vals = p[:, y, x]
    print(f"{name:18s} ({x:3d},{y:3d}) C={vals[0]:6.2f} M={vals[1]:6.2f} "
          f"Y={vals[2]:6.2f} K={vals[3]:6.2f} 总量={vals.sum():7.2f}")

for method, tag in ((core.METHOD_PROPORTIONAL, "prop"), (core.METHOD_UCR, "ucr")):
    margin = core.dilate(s.text_mask, 2) if method == core.METHOD_UCR else no_protect
    margin_rects = [s.text_region] if method == core.METHOD_UCR else None
    r = core.analyze(p, 300, method, margin, drop_threshold=15.0)
    print(f"\n=== {tag} 统计 === {r.stats}")
    x, y = s.anchors["大片深块370"]
    print("深块370 处理后:", np.round(r.plates_out[:, y, x], 2),
          "总量", round(r.plates_out[:, y, x].sum(), 2))
    if method == core.METHOD_UCR:
        gy, gx = (int(v) for v in np.argwhere(s.text_mask)[0])
        print("字形像素 处理后:", np.round(r.plates_out[:, gy, gx], 2),
              "未解决:", bool(r.unresolved_mask[gy, gx]))
    save(view.render_report(r.plates_out, r, "composite", "exceed",
                            protected_rects=margin_rects),
         f"composite_exceed_{tag}.png")
    save(view.render_report(r.plates_out, r, "total", "unresolved"),
         f"heatmap_unresolved_{tag}.png")
    save(view.render_report(r.plates_out, r, "composite", "drop"),
         f"drop_warn_{tag}.png")

# 单通道视图 + 无处理原图
r0 = core.analyze(p, 300, core.METHOD_NONE, no_protect)
for ch in ("C", "M", "Y", "K"):
    save(view.render_base(p, ch, 300), f"channel_{ch}.png")
save(view.render_report(p, r0, "composite", "exceed"), "original_exceed.png")
save(view.render_base(p, "total", 300), "heatmap_original.png")

# 导出四张版图示例
paths = core.export_plates(r.plates_out, OUT, prefix="plate_ucr")
print("\n导出:", [os.path.basename(x) for x in paths])
core.export_anchor_csv(os.path.join(OUT, "anchors.csv"), s.anchors, p,
                       r.plates_out, 300)
print("预览图已写入", OUT)
