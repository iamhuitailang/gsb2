# 文档历史续读服务

Node.js 22 或更新版本。运行 `node server.mjs`，终端打印本地地址。服务预置 68 万条历史记录。`JOURNAL` 可指定存放新增修订的本地日志路径。

- `GET /history?after=679950&limit=32` 返回 `through`、`next`、`done` 和 `rows`。`after` 对应调用方上次读到的位置。
- `POST /edits` 接收 `{"edit":"本次修改","page":1}`，返回落盘后的变更及顺序号。
- 历史客户端可在续页与重试时带上首次响应给出的 `through` 参数。结果保留既有字段和顺序。
