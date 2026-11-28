"""pngfilt 自测：边界规则、往返一致性、独立库回读与范围外提示。

运行：python -I -m unittest tests.test_pngfilt -v
"""

from __future__ import annotations

import io
import os
import struct
import tempfile
import unittest
import zlib

from PIL import Image

from pngfilt.png_io import read_png, write_png, UnsupportedPng, PngFormatError
from pngfilt.filters import (
    paeth,
    unfilter,
    filter_scanline,
    build_filtered,
    adaptive_choices,
    FILTER_CODES,
)
from pngfilt.analyze import reconstruct
from pngfilt.rewrite import rewrite, verify_roundtrip, benchmark
from pngfilt import synth


def _encode_png(
    path: str,
    width: int,
    height: int,
    color_type: int,
    bit_depth: int,
    filtered: bytes,
    interlace: int = 0,
    level: int = 6,
) -> None:
    """用最小 PNG 编码把给定滤波字节流落盘（测试夹具，不经过 Pillow）。"""
    channels = {0: 1, 2: 3, 4: 2, 6: 4}[color_type]
    ihdr = struct.pack(
        ">IIBBBBB", width, height, bit_depth, color_type, 0, 0, interlace
    )

    def chunk(ctype: bytes, body: bytes) -> bytes:
        return (
            struct.pack(">I", len(body))
            + ctype
            + body
            + struct.pack(">I", zlib.crc32(ctype + body) & 0xFFFFFFFF)
        )

    out = b"\x89PNG\r\n\x1a\n"
    out += chunk(b"IHDR", ihdr)
    out += chunk(b"IDAT", zlib.compress(filtered, level))
    out += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(out)


def _solid_filtered(width: int, height: int, channels: int, code: int) -> bytes:
    stride = width * channels
    row = bytes([code]) + bytes(stride)  # 全零像素，任何滤波器残差都为 0
    return row * height


class PaethTests(unittest.TestCase):
    def test_paeth_known_values(self):
        # 规范平局规则：pa<=pb 且 pa<=pc 选 a；否则 pb<=pc 选 b；再否则选 c
        self.assertEqual(paeth(0, 0, 0), 0)
        self.assertEqual(paeth(10, 10, 0), 10)      # pa=pb=0，平局选 a
        self.assertEqual(paeth(10, 20, 9), 20)      # p=21：pa=11、pb=1、pc=12 → b
        self.assertEqual(paeth(10, 20, 19), 10)     # p=11：pa=1、pb=9、pc=8 → a


class BoundaryTests(unittest.TestCase):
    """首行与每行开头的零值边界规则。"""

    def test_first_row_up_is_none_equivalent(self):
        # 首行没有上一行：Up 的 b=0，残差等于原始字节
        cur = bytes([10, 20, 30, 40])
        self.assertEqual(filter_scanline(2, cur, None, 1), cur)   # Up
        self.assertEqual(filter_scanline(0, cur, None, 1), cur)   # None

    def test_row_start_sub_has_no_left_neighbor(self):
        # 行首第一个字节 a=0，Sub 残差 = 原值；第二个字节才减左邻
        cur = bytes([10, 20, 30])
        out = filter_scanline(1, cur, None, 1)
        self.assertEqual(out, bytes([10, 20 - 10, 30 - 20]))

    def test_rgb_row_start_bpp3_no_channel_cross_talk(self):
        # RGB 时 bpp=3：行首 3 个字节都没有左邻，第 4 个字节减的是
        # 左侧像素的 R 分量，而不是紧邻的 B 分量
        cur = bytes([10, 20, 30, 40, 50, 60])
        out = filter_scanline(1, cur, None, 3)
        self.assertEqual(out, bytes([10, 20, 30, 40 - 10, 50 - 20, 60 - 30]))

    def test_average_first_row_uses_half_left_only(self):
        # 首行 Average：b=0，预测值 = floor(a/2)
        cur = bytes([10, 20, 30])
        out = filter_scanline(3, cur, None, 1)
        self.assertEqual(out, bytes([10, (20 - 5) & 0xFF, (30 - 10) & 0xFF]))

    def test_paeth_first_row_and_row_start(self):
        cur = bytes([10, 20, 30, 40])
        out = filter_scanline(4, cur, None, 1)
        # 行首 a=b=c=0 → paeth=0；之后 b=c=0，paeth 始终选 a
        self.assertEqual(out, bytes([10, 20 - 10, 30 - 20, 40 - 30]))

    def test_mod256_wraparound(self):
        # 正向与反向在字节域 mod 256 闭合。
        # 首行（prev=None）直接用单行流；跨行情形构造两行流，第二行的上一行
        # 就是第一行（unfilter 对单行输入按规范一律视为首行）。
        first = bytes([200, 100])
        cur = bytes([5, 250])
        for code in FILTER_CODES:
            filt = filter_scanline(code, cur, first, 1)
            got_first = unfilter(bytes([0]) + first, len(cur), 1)[0]
            self.assertEqual(bytes(got_first), first)
            two_rows = bytes([0]) + first + bytes([code]) + filt
            rows = unfilter(two_rows, len(cur), 1)
            self.assertEqual(bytes(rows[1]), cur, f"filter {code} 跨行往返不闭合")


class RoundtripTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _make_png(self, name, mode, size, painter):
        path = os.path.join(self.tmp.name, name)
        img = Image.new(mode, size)
        for xy in [(x, y) for y in range(size[1]) for x in range(size[0])]:
            img.putpixel(xy, painter(*xy))
        img.save(path, format="PNG", compress_level=6)
        return path

    def test_gray_and_rgb_all_strategies_roundtrip(self):
        paths = [
            self._make_png("g.png", "L", (24, 17), lambda x, y: (x * 11 + y * 7) & 0xFF),
            self._make_png("rgb.png", "RGB", (24, 17),
                           lambda x, y: ((x * 9) & 255, (y * 13) & 255, ((x + y) * 5) & 255)),
        ]
        for path in paths:
            img = read_png(path)
            src_pixels = Image.open(path).tobytes()
            for strategy in ("none", "sub", "up", "average", "paeth", "adaptive", "original"):
                out = os.path.join(self.tmp.name, f"out.{strategy}.png")
                info = rewrite(img, strategy, out)
                verify = verify_roundtrip(img, out)
                self.assertTrue(verify["ok"], f"{path} {strategy}: {verify['errors']}")
                # 独立库直接比对一次，不依赖 verify 的封装
                self.assertEqual(Image.open(out).tobytes(), src_pixels)
                # IHDR 三要素保持原样
                re_img = read_png(out)
                self.assertEqual((re_img.bit_depth, re_img.color_type),
                                 (img.bit_depth, img.color_type))
                self.assertEqual((re_img.width, re_img.height), (img.width, img.height))
                self.assertEqual(info["bytes_filtered"], len(img.raw))

    def test_benchmark_all_verify_and_same_filtered_size(self):
        path = self._make_png("b.png", "L", (32, 32), lambda x, y: (x ^ y) & 255)
        img = read_png(path)
        reports = benchmark(img, self.tmp.name, "b", level=6)
        self.assertEqual(len(reports), 7)
        for r in reports:
            self.assertTrue(r["verify"]["ok"])
            self.assertEqual(r["bytes_filtered"], len(img.raw))

    def test_ancillary_chunks_pass_through(self):
        # tEXt 等附属 chunk 必须原样透传，重写只允许动 filter 与 deflate
        from PIL import PngImagePlugin
        path = os.path.join(self.tmp.name, "text.png")
        img = Image.new("L", (20, 20))
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "hello-ancillary")
        info.add_text("Author", "pngfilt")
        img.save(path, pnginfo=info)
        src = read_png(path)
        self.assertEqual([c[0] for c in src.ancillary], [b"tEXt", b"tEXt"])
        out = os.path.join(self.tmp.name, "text.out.png")
        rewrite(src, "up", out)
        dst = read_png(out)
        self.assertEqual(dst.ancillary, src.ancillary)
        with Image.open(path) as a, Image.open(out) as b:
            self.assertEqual(a.text, b.text)
            self.assertEqual(a.tobytes(), b.tobytes())

    def test_adaptive_picks_up_for_vertical_correlation(self):
        # 每行相同的图，adaptive 应大量选 Up（首行除外）
        path = self._make_png("v.png", "L", (16, 16), lambda x, y: (x * 17) & 255)
        img = read_png(path)
        rows = reconstruct(img)
        choices, costs = adaptive_choices(rows, img.bpp)
        # 第 2 行起 Up 的残差全为 0，代价必然最小
        self.assertEqual(choices[1:], [2] * (img.height - 1))
        self.assertEqual(costs[2][1:], [0] * (img.height - 1))

    def test_filter_unfilter_inverse_on_handcrafted_file(self):
        # 手工构造一个混合 filter 选择的灰度文件，自解析必须还原
        width, height, ch = 4, 3, 1
        pixels = [
            [1, 2, 3, 4],
            [5, 6, 7, 8],
            [9, 10, 11, 12],
        ]
        raw_rows = [bytearray(v) for v in pixels]
        choices = [0, 1, 4]
        filtered = build_filtered(raw_rows, ch, choices)
        path = os.path.join(self.tmp.name, "hand.png")
        _encode_png(path, width, height, 0, 8, filtered)
        img = read_png(path)
        self.assertEqual(img.filter_types(), choices)
        self.assertEqual([list(r) for r in reconstruct(img)], pixels)


class UnsupportedTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _png_bytes(self, color_type, bit_depth, interlace=0):
        width = height = 8
        channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
        stride = width * channels * (bit_depth // 8)
        filtered = (bytes([0]) + bytes(stride)) * height

        def chunk(ctype, body):
            return (struct.pack(">I", len(body)) + ctype + body +
                    struct.pack(">I", zlib.crc32(ctype + body) & 0xFFFFFFFF))

        ihdr = struct.pack(">IIBBBBB", width, height, bit_depth, color_type, 0, 0, interlace)
        return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
                + chunk(b"IDAT", zlib.compress(filtered)) + chunk(b"IEND", b""))

    def test_out_of_scope_images_rejected_original_kept(self):
        cases = [
            ("palette.png", 3, 8, 0),
            ("rgba.png", 6, 8, 0),
            ("gray16.png", 0, 16, 0),
            ("interlaced.png", 0, 8, 1),
        ]
        for name, ct, bd, il in cases:
            path = os.path.join(self.tmp.name, name)
            with open(path, "wb") as f:
                f.write(self._png_bytes(ct, bd, il))
            before = os.path.getsize(path)
            with self.assertRaises(UnsupportedPng):
                read_png(path)
            self.assertEqual(os.path.getsize(path), before)  # 原文件原样保留

    def test_bad_signature_and_crc(self):
        path = os.path.join(self.tmp.name, "bad.png")
        with open(path, "wb") as f:
            f.write(b"not a png at all")
        with self.assertRaises(PngFormatError):
            read_png(path)

        good = self._png_bytes(0, 8)
        # 翻转 IDAT 附近一个字节破坏 CRC
        corrupted = bytearray(good)
        corrupted[-8] ^= 0xFF
        path2 = os.path.join(self.tmp.name, "crc.png")
        with open(path2, "wb") as f:
            f.write(bytes(corrupted))
        with self.assertRaises(PngFormatError):
            read_png(path2)


class SynthTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_synth_images_are_in_scope_and_benchmarkable(self):
        paths = synth.make_all(self.tmp.name, level=6)
        self.assertEqual(set(paths), {"vertical_stripes", "horizontal_gradient", "random"})
        for name, path in paths.items():
            img = read_png(path)
            self.assertEqual((img.bit_depth, img.color_type, img.channels), (8, 0, 1))
            reports = benchmark(img, os.path.join(self.tmp.name, "b"), name, level=6)
            self.assertTrue(all(r["verify"]["ok"] for r in reports))

    def test_correlation_direction_drives_winner(self):
        # 真实结论（跑出来的，不是想当然）：
        # - 竖条：五种滤波器落盘差距很小，None 甚至最优——整图只有两种重复行，
        #   LZ77 直接回填整行，预测器带来的残差结构反而是噪声；
        # - 横向缓变：Sub 每行产出同一个常量字节，重复度最高，显著优于 Up。
        paths = synth.make_all(self.tmp.name, level=6)
        stripe = read_png(paths["vertical_stripes"])
        s_reports = {r["strategy"]: r for r in benchmark(
            stripe, os.path.join(self.tmp.name, "b2"), "stripe", level=6)}
        sizes = [s_reports[n]["file_size"] for n in ("none", "sub", "up", "average", "paeth")]
        self.assertLess((max(sizes) - min(sizes)) / min(sizes), 0.10)

        grad = read_png(paths["horizontal_gradient"])
        g_reports = {r["strategy"]: r for r in benchmark(
            grad, os.path.join(self.tmp.name, "b2b"), "gradient", level=6)}
        self.assertLess(g_reports["sub"]["file_size"], g_reports["up"]["file_size"])

        # 需求 4 的关键反直觉点：缓变上 Up 残差总和远小于 Sub，落盘却更大
        from pngfilt.filters import residual_stats
        stats = residual_stats(reconstruct(grad), grad.bpp)
        self.assertLess(stats[2]["abs_sum"], stats[1]["abs_sum"])
        self.assertGreater(g_reports["up"]["file_size"], g_reports["sub"]["file_size"])

    def test_random_has_no_clear_winner(self):
        # 随机纹理：五种固定滤波器落盘尺寸差距应很小（相对差距 < 5%）
        paths = synth.make_all(self.tmp.name, level=6)
        img = read_png(paths["random"])
        reports = benchmark(img, os.path.join(self.tmp.name, "b3"), "random", level=6)
        fixed = [r for r in reports if r["strategy"] in ("none", "sub", "up", "average", "paeth")]
        sizes = [r["file_size"] for r in fixed]
        self.assertLess((max(sizes) - min(sizes)) / min(sizes), 0.05)


if __name__ == "__main__":
    unittest.main()
