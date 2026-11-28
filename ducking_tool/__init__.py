"""本地自动压低背景音乐（ducking）工具。

模块划分：
- audio_io: 音频解码/写出/计量，不修改也不覆盖源文件
- vad:       基于帧能量的旁白段检测
- envelope:  平滑增益包络（提前量/恢复时长/人工覆盖）
- render:    唯一的混音渲染入口，预览与导出共用
- synth:     程序生成测试音块
"""

__all__ = ["audio_io", "vad", "envelope", "render", "synth"]
