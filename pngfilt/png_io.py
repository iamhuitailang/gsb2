"""PNG 底层读写：chunk 解析、IHDR 校验、IDAT 拼接与 zlib 解压/压缩。

严格按 PNG 规范（ISO/IEC 15944 与 RFC 2083）实现，仅依赖标准库。
支持范围之外的图抛 :class:`UnsupportedPng`，调用方负责提示并保留原文件。
"""

from __future__ import annotations

import struct
import zlib
from dataclasses import dataclass

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# 颜色类型 -> (通道数, 允许的位深)
_COLOR_TYPE_INFO = {
    0: (1, (8,)),       # 灰度
    2: (3, (8,)),       # 真彩色 RGB
    3: (1, (1, 2, 4, 8)),  # 索引色（本工具不支持）
    4: (2, (8, 16)),    # 灰度 + alpha（本工具不支持）
    6: (4, (8, 16)),    # RGBA（本工具不支持）
}


class PngFormatError(Exception):
    """文件不是合法 PNG（签名、chunk、CRC 或解压数据长度有问题）。"""


class UnsupportedPng(Exception):
    """合法 PNG，但超出本工具承诺的处理范围。"""


@dataclass
class PngImage:
    """一张已解码到「滤波后扫描线」层面的 PNG。

    raw:        IDAT 解压后的原始字节，每行 = 1 字节 filter type + 扫描线数据
    width/height/bit_depth/color_type: 直接取自 IHDR，重写时原样保留
    channels:   每像素字节数（灰度=1，RGB=3）
    stride:     每行扫描线数据的字节数（不含行首 filter 字节）
    ancillary:  除 IHDR/IDAT/IEND 外的其他 chunk（tEXt、gAMA 等），重写时透传
    source:     源文件路径（仅用于报告）
    """

    raw: bytes
    width: int
    height: int
    bit_depth: int
    color_type: int
    channels: int
    stride: int
    ancillary: list[tuple[bytes, bytes]]
    source: str = ""

    @property
    def bpp(self) -> int:
        """滤波器规范里的 bpp：每像素字节数（本工具范围内 1 或 3）。"""
        return self.channels

    def lines(self) -> list[bytes]:
        """按行切分 raw，每行含行首的 filter type 字节。"""
        row_len = self.stride + 1
        return [self.raw[i : i + row_len] for i in range(0, len(self.raw), row_len)]

    def filter_types(self) -> list[int]:
        """源文件每一行实际使用的滤波器编号 0..4。"""
        return [line[0] for line in self.lines()]


def _chunks(data: bytes):
    """依次产出 (类型, 数据, 起始偏移)，并校验 CRC。"""
    if not data.startswith(PNG_SIGNATURE):
        raise PngFormatError("不是 PNG：8 字节签名不匹配")
    pos = len(PNG_SIGNATURE)
    seen_ihdr = False
    seen_iend = False
    while pos < len(data):
        if pos + 8 > len(data):
            raise PngFormatError(f"chunk 头被截断（偏移 {pos}）")
        length, ctype = struct.unpack(">I4s", data[pos : pos + 8])
        body_start = pos + 8
        body_end = body_start + length
        crc_end = body_end + 4
        if crc_end > len(data):
            raise PngFormatError(f"{ctype!r} chunk 数据被截断")
        body = data[body_start:body_end]
        (crc_stored,) = struct.unpack(">I", data[body_end:crc_end])
        crc_calc = zlib.crc32(ctype + body) & 0xFFFFFFFF
        if crc_stored != crc_calc:
            raise PngFormatError(f"{ctype.decode('latin1')} chunk CRC 校验失败，文件可能已损坏")
        if ctype == b"IHDR":
            if seen_ihdr:
                raise PngFormatError("出现多个 IHDR chunk")
            seen_ihdr = True
        if ctype == b"IEND":
            seen_iend = True
            yield ctype, body, pos
            break
        yield ctype, body, pos
        pos = crc_end
    if not seen_iend:
        raise PngFormatError("缺少 IEND chunk")


def read_png(path: str) -> PngImage:
    """读取 PNG 到 :class:`PngImage`，只做格式与范围校验，不做滤波还原。"""
    with open(path, "rb") as f:
        data = f.read()

    ihdr = None
    idat = bytearray()
    ancillary: list[tuple[bytes, bytes]] = []
    for ctype, body, _off in _chunks(data):
        if ctype == b"IHDR":
            ihdr = body
        elif ctype == b"IDAT":
            idat.extend(body)
        elif ctype == b"IEND":
            pass
        else:
            # 非关键 chunk 原样保留（含顺序），重写时透传
            ancillary.append((ctype, body))

    if ihdr is None:
        raise PngFormatError("缺少 IHDR chunk")
    if len(ihdr) != 13:
        raise PngFormatError("IHDR 长度不是 13 字节")
    width, height, bit_depth, color_type, compression, filt_method, interlace = struct.unpack(
        ">IIBBBBB", ihdr
    )
    if width == 0 or height == 0:
        raise PngFormatError("IHDR 中宽或高为 0")
    if compression != 0:
        raise UnsupportedPng(f"压缩方法 {compression} 非标准（仅支持 0/deflate）")
    if filt_method != 0:
        raise UnsupportedPng(f"滤波方法 {filt_method} 非标准（仅支持 0）")
    if interlace != 0:
        raise UnsupportedPng("隔行扫描（Adam7）的 PNG 不在处理范围内，原文件未改动")
    if color_type not in _COLOR_TYPE_INFO:
        raise UnsupportedPng(f"颜色类型 {color_type} 非标准 PNG")
    channels, allowed_depths = _COLOR_TYPE_INFO[color_type]
    if color_type not in (0, 2):
        names = {3: "索引色（palette）", 4: "灰度+alpha", 6: "RGBA 真彩色"}
        raise UnsupportedPng(
            f"颜色类型 {color_type}（{names[color_type]}）不在处理范围内，"
            "本工具只接收 8 位灰度或 RGB；原文件未改动"
        )
    if bit_depth not in allowed_depths or bit_depth != 8:
        raise UnsupportedPng(
            f"位深 {bit_depth} 位不在处理范围内，本工具只接收 8 位图像；原文件未改动"
        )

    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error as exc:
        raise PngFormatError(f"IDAT 的 zlib 数据无法解压：{exc}") from exc

    stride = width * channels
    expected = height * (stride + 1)
    if len(raw) != expected:
        raise PngFormatError(
            f"解压后 {len(raw)} 字节，与 {height} 行 × {stride + 1} 字节（含 filter 字节）不符"
        )

    img = PngImage(
        raw=bytes(raw),
        width=width,
        height=height,
        bit_depth=bit_depth,
        color_type=color_type,
        channels=channels,
        stride=stride,
        ancillary=ancillary,
        source=path,
    )
    # 顺手验证所有行的 filter 编号合法
    for y, code in enumerate(img.filter_types()):
        if code > 4:
            raise PngFormatError(f"第 {y} 行的 filter type={code} 非法（只允许 0..4）")
    return img


def _pack_chunk(ctype: bytes, body: bytes) -> bytes:
    return (
        struct.pack(">I", len(body))
        + ctype
        + body
        + struct.pack(">I", zlib.crc32(ctype + body) & 0xFFFFFFFF)
    )


def write_png(path: str, img: PngImage, filtered: bytes, level: int = 6) -> int:
    """按 img 的 IHDR 参数把新滤波字节流编码成 PNG 写盘，返回文件字节数。

    filtered 必须与 img.raw 等长（同样是「filter 字节 + 扫描线」逐行排列）。
    宽高、位深、颜色类型、隔行标志以及附属 chunk 全部保持原样，
    唯一允许变化的是逐行 filter 选择与该固定压缩级别下的 deflate 输出。
    """
    if len(filtered) != len(img.raw):
        raise ValueError("新滤波数据长度与原图不一致，拒绝写出")
    ihdr_body = struct.pack(
        ">IIBBBBB",
        img.width,
        img.height,
        img.bit_depth,
        img.color_type,
        0,  # compression method
        0,  # filter method
        0,  # interlace（read 时已限定为 0）
    )
    compressed = zlib.compress(filtered, level)
    out = bytearray(PNG_SIGNATURE)
    out += _pack_chunk(b"IHDR", ihdr_body)
    for ctype, body in img.ancillary:
        out += _pack_chunk(ctype, body)
    out += _pack_chunk(b"IDAT", compressed)
    out += _pack_chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(out)
    return len(out)
