"""内置的一套简短电子价签模板与演示门店。

首次启动且数据库为空时，服务会把这套模板同时写入：
- 草稿版本 v1（后续编辑在其上做乐观并发控制）；
- 已发布版本 ``v1``（不可变快照）；
- 三家演示门店的当前指向（均为 ``v1``）。
"""

from __future__ import annotations

TEMPLATE_ID = "esl-fresh-demo"

#: 一套简短的生鲜门店电子价签模板（296x128 点阵，5 个元素）。
DEFAULT_TEMPLATE: dict = {
    "template_id": TEMPLATE_ID,
    "name": "社区生鲜价签-短版",
    "spec_version": "demo-1",
    "canvas": {
        "width_mm": 29.6,
        "height_mm": 12.8,
        "resolution": "296x128",
        "background": "#FFFFFF",
    },
    "elements": [
        {"id": "store", "type": "text", "field": "store_name",
         "x": 8, "y": 6, "font_size": 12, "color": "#555555"},
        {"id": "product", "type": "text", "field": "product_name",
         "x": 8, "y": 24, "font_size": 20, "bold": True, "color": "#222222"},
        {"id": "price", "type": "price", "field": "price",
         "x": 8, "y": 54, "font_size": 46, "bold": True, "color": "#D43030"},
        {"id": "unit", "type": "text", "field": "unit",
         "x": 160, "y": 82, "font_size": 14, "color": "#333333"},
        {"id": "promo", "type": "text", "field": "promo",
         "x": 8, "y": 106, "font_size": 16, "bold": True, "color": "#D43030"},
    ],
    "sample_data": {
        "store_name": "阳光菜场·望京店",
        "product_name": "海南香蕉",
        "price": "3.99",
        "unit": "/500g",
        "promo": "今日特价 满10减2",
    },
}

#: 内置演示门店（首次启动时全部指向初始发布版本 v1）。
SEED_STORES: list[dict] = [
    {"store_id": "store-001", "name": "阳光菜场·望京店"},
    {"store_id": "store-002", "name": "阳光菜场·中关村店"},
    {"store_id": "store-003", "name": "阳光菜场·亦庄店"},
]
