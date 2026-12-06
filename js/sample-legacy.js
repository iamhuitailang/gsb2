/* 内置遗留样例(v1 写法)的兜底副本; 同内容另存于 samples/legacy-config.json */
(function (root) {
  root.LEGACY_SAMPLE = `{
  "version": 1,
  "_comment": "2019 年桌边控制页导出的老配置, 连字符组合键 + area 命名",
  "shortcuts": [
    { "area": "app",      "command": "save",       "key": "ctrl-s" },
    { "area": "app",      "command": "search",     "key": "ctrl-f" },
    { "area": "app",      "command": "help",       "key": "f1" },
    { "area": "richtext", "command": "bold",       "key": "ctrl-b" },
    { "area": "richtext", "command": "italic",     "key": "ctrl-i" },
    { "area": "richtext", "command": "comment",    "key": "ctrl-/" },
    { "area": "richtext", "command": "insertTime", "key": "f8" },
    { "area": "richtext", "command": "foldAll",    "key": "ctrl-k ctrl-0" },
    { "area": "richtext", "command": "teleport",   "key": "ctrl-t" },
    { "area": "richtext", "command": "underline",  "key": "ctrl+?" },
    { "area": "table",    "command": "newItem",    "key": "ctrl-n" },
    { "area": "table",    "command": "deleteItem", "key": "delete" },
    { "area": "table",    "command": "jumpTop",    "key": "g g" },
    { "area": "table",    "command": "jumpBottom", "key": "g shift-g" },
    { "area": "table",    "command": "renameItem", "key": "f2" },
    { "area": "table",    "command": "selectAll",  "key": "ctrl-a" },
    { "area": "table",    "command": "duplicateItem", "key": "ctrl-d" },
    { "area": "booth",    "command": "save",       "key": "ctrl-s" },
    { "area": "table",    "command": "moveItemUp", "key": "" }
  ]
}`;
})(typeof self !== 'undefined' ? self : this);
