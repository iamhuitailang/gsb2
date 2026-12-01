# 本地样册预览接口

同一份样册按**纸型(A4/A3) × 语言(zh/en)** 生成多个预览版本, 每份预览带一个
**识别值(ETag)**, 页面凭它判断本地缓存还能不能继续用, 不必每次重新下载。

纯 Python 3 标准库实现, 无第三方依赖。

## 快速开始

```bash
# 启动服务(默认 127.0.0.1:8080, 数据目录 ./.preview_data)
python3 run_server.py

# 运行全部固定用例
python3 run_tests.py
```

启动时自动登记样册 `C001` 并预生成 2 纸型 × 2 语言共 4 个样例版本。

## HTTP 接口

### 1. 查询预览 `GET /catalogs/<catalog>/previews?paper=A4&language=zh[&tag=<识别值>]`

- 不带 `tag`: 返回完整预览 JSON, 含 `content` 与当前 `tag`;
- 带 `tag`(或 `If-None-Match` 头):
  - 识别值与当前**请求条件 + 内容**完全一致 → `304 Not Modified`, 页面继续用缓存;
  - 不一致(内容改过 / 换了语言或纸型) → `200` 返回新内容与新识别值, `usable=false`。

```json
{
  "catalog": "C001",
  "paper": "A4",
  "language": "zh",
  "tag": "27c92c11...",
  "content": "样册 C001\n纸型: A4\n...",
  "settings_revision": 1,
  "usable": false,
  "stale": false
}
```

### 2. 版本清单 `GET /catalogs/<catalog>/versions`

列出全部纸型×语言版本的识别值、就绪与过期状态。

### 3. 修改纸型设置 `POST /catalogs/<catalog>/papers/<paper>/settings`

请求体为设置 JSON。**只递增该纸型的设置版本**, 该纸型下各语言版本随之失效;
其它纸型的识别值与缓存不受影响。返回新的 `settings_revision`。

## 关键设计

| 需求 | 实现方式 |
| --- | --- |
| 识别值与内容/条件严格绑定 | `SHA256(前缀 | 样册 | 纸型 | 语言 | 设置版本 | 实际文本)`, 条件不同值必然不同, 跨语言无法抵用 |
| 旧结果始终对应完整旧内容 | 预览按识别值做**内容寻址**存为不可变 blob, 重生成只新增 blob 并移动指针, 旧 blob 不删不改 |
| 改一纸型只影响该纸型 | 每个纸型独立 `revision`; 只有指针 revision 落后于设置 revision 的版本才会重新生成 |
| 并发只生成一份 | 进程内按 `(样册, 纸型, 语言)` single-flight, 跟随请求等待同一任务; 失败清除任务, 下次请求自动重试 |
| 重启后有效版本仍可查 | `meta.json` 原子落盘记录指针; 启动时丢弃指向缺失 blob 的指针, 其余原样恢复 |
| 不留半成品 | blob 与 meta 均为「临时文件 + fsync + 原子 rename」, 生成中断只清理临时文件 |

### 识别值公式

```
tag = sha256("\x1f".join([
    "catalog-preview-v1", catalog, paper, language,
    str(settings_revision), content
]))
```

因为语言、纸型、样册编号和设置版本都参与哈希, 即使两份预览文本偶然相同,
识别值也不同——改语言后拿另一语言的值抵用在机制上不成立。

## 目录结构

```
catalog_preview/
    identity.py    # 识别值计算
    storage.py     # 内容寻址 blob + 原子 meta 指针
    generator.py   # 确定性预览生成器(真实系统替换为排版流水线即可)
    service.py     # 核心服务: 条件校验 / single-flight / 设置失效 / 恢复
    server.py      # HTTP 层(304 语义)
    cli.py         # 命令行入口
tests/
    test_service.py  # 服务层固定用例(11 个)
    test_http.py     # HTTP 端到端固定用例(7 个)
run_server.py    # 服务启动入口
run_tests.py     # 测试入口
```

## 固定用例覆盖

- **命中 / 不命中**: 正确识别值 304, 错误值 200; 识别值可用 `(条件+文本)` 独立复算核对;
- **跨语言拒绝**: 中文 tag 请求英文版必然 `usable=false`, 两 tag 机制上不同;
- **设置隔离**: 改 A4 只令 A4 两语言产生新 tag, A3 旧缓存继续 304, 旧 blob 完整可读;
- **两种语言并行**: 无缓存状态下 zh/en 同时首读, 各生成一次、内容互不串;
- **同版本并发合并**: 两个请求同时打向待生成版本, 只产生一份预览;
- **重新生成中断**: 注入故障后返回可重试错误、无 `.tmp` 残留、旧 blob 完好, 重试成功;
- **重启恢复**: 新进程从同一数据目录加载, 有效版本与识别值原样可查。
