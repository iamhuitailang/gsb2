# 双语课件提案审批本地服务

修订本地课件时，用来验证"编辑究竟改了原提案中的哪一条"的完整流程。纯 Python 标准库实现，
无需安装任何第三方依赖；数据落在单个 JSON 文件里，服务重启后全部历史可查。

## 解决的问题

1. 课件有中英两个语言版本，每段用稳定编号（`seg_id`）寻址，两语文本长度不要求一致。
   提案可指定只关联一种语言（`single`），或要求两语对应段同时变更（`bilingual`）。
2. 审批人看到的是**提案提出时**的段落版本（快照含 `base_version` + `base_text`）。
   两条提案改同一段时先落地一个，另一条审批会收到 409，明确显示原稿已被动过、
   当前版本和改动来源提案，调用 reconfirm 重新对齐现稿后才能落稿。
3. 双语提案任一边没有对应段即按"缺项"整单拒绝，不会落下半套数据。
   每次发布冻结当时的完整双语文本，已发出的旧稿永远按发布时固定的版本读取。
4. `demo/run_demo.py` 是本机可复验小样：两个提案改不同段并行完成、有交叠的冲突重确认、
   缺项拒绝、发布幂等（同一发布请求重发不另起一版）、杀进程重启后数据完整，共 33 项断言。
5. 每次落稿保留段落级 unified diff、审批人与时间；`/explain/{lang}/{seg_id}` 可查询
   指定一句为何在当前公开版仍没变化（待审批 / 已落稿未发布 / 公开版冻结在旧版）。

## 目录结构

```
courseware_service/
  errors.py     # 业务错误类型
  storage.py    # 单文件 JSON 持久化（fcntl 锁 + 原子替换；ServiceError 也保留审计事件）
  service.py    # 领域逻辑：提案快照、乐观冲突检测、reconfirm、发布冻结、explain
  app.py        # http.server 路由层（ThreadingHTTPServer）
  main.py       # 参数解析入口
run_server.py   # -I 隔离模式启动器（显式插入仓库路径，不依赖 cwd/PYTHONPATH）
demo/run_demo.py  # 端到端小样，真实拉起子进程服务跑全部场景
```

## 运行

需要 Python 3.10+（开发环境为 3.13）。

```bash
# 一键复验（自动找空闲端口、用临时数据目录、结束后打印数据文件位置）
python3 demo/run_demo.py

# 手动起服务
python3 run_server.py --port 8000 --data ./data/courseware.json
```

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/admin/seed` | 灌入初始段落 |
| GET | `/doc` | 工作稿（每段当前文本与版本） |
| GET | `/public` | 当前公开版（最近一次发布的冻结快照） |
| POST | `/proposals` | 提交提案，`mode=single` 带 `lang`，或 `mode=bilingual` |
| GET | `/proposals[?status=pending]` | 提案列表（含实时 `stale_items` 冲突标记） |
| GET | `/proposals/{id}` | 提案详情（含提出时原文快照） |
| POST | `/proposals/{id}/approve` | 审批；原稿被动过返回 409 + 冲突明细 |
| POST | `/proposals/{id}/reconfirm` | 冲突后把基线重新对齐现稿，可同时修订新文本 |
| POST | `/releases` | 发布，必带 `idempotency_key`，重发返回同一版 |
| GET | `/releases` / `/releases/{no}` | 发布列表 / 指定旧版的冻结内容 |
| GET | `/explain/{zh|en}/{seg_id}` | 解释某句为何公开版没变化，附 diff 历史 |
| GET | `/audit` | 全部事件流水 |

### 提案请求示例

只改中文版：

```json
{
  "mode": "single",
  "lang": "zh",
  "title": "修订 s1 标题",
  "items": [{"seg_id": "s1", "new_text": "第一课：变量、赋值与类型"}]
}
```

中英对应段一起改（任一语言缺段即整单拒绝）：

```json
{
  "mode": "bilingual",
  "title": "s2 双语同步修订",
  "items": [{
    "seg_id": "s2",
    "changes": {
      "zh": "变量在首次使用前必须显式声明，并标注类型。",
      "en": "Declare every variable explicitly with a type before first use."
    }
  }]
}
```

### 冲突响应示例（HTTP 409）

```json
{
  "error": {
    "code": "original_changed",
    "message": "原稿已被其他提案改动，请先查看冲突并重新确认（reconfirm）",
    "details": {
      "proposal_id": "p4",
      "conflicts": [{
        "lang": "en",
        "seg_id": "s3",
        "base_version": 1,
        "current_version": 2,
        "current_text": "Assignment copies the RHS value into the LHS variable.",
        "changed_by_proposal": "p3",
        "reason": "original_changed"
      }]
    }
  }
}
```

## 关键设计约定

- **段落版本**：每段带单调递增 `version`，只有文本真正变化才 +1；提案创建时快照
  `base_version/base_text`，审批做乐观版本检查，不做长事务锁。
- **双语原子性**：双语提案的所有条目在同一次审批事务内落稿，要么全成要么整单冲突。
- **发布幂等**：`idempotency_key -> release_no` 映射落库，重放同一请求返回原发布记录。
- **旧稿冻结**：发布记录内嵌完整段落快照（文本 + 版本），后续改动不影响任何历史发布。
- **持久化**：所有写操作在 `RLock + fcntl.flock` 串行事务内完成，临时文件 `os.replace`
  原子落盘；业务拒绝（如缺项、冲突）的审计事件同样保留，程序异常才回滚。
- **并发**：10 条提案同时审批同一段时，恰好 1 条成功、其余 9 条收到 409，版本不跳号。
