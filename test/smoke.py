"""浏览器冒烟测试：用系统 Chrome 加载页面，走一遍核心交互链路。
运行：python3 test/smoke.py
"""
import json
import sys
import pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
URL = (ROOT / "index.html").as_uri()

results = []


def check(name, cond, extra=""):
    results.append((name, bool(cond), extra))
    print(("  ✓ " if cond else "  ✗ ") + name + ("" if cond else "  >> " + str(extra)))


with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

    page.goto(URL)
    page.evaluate("localStorage.clear()")
    page.reload()
    page.wait_for_selector(".mcard")

    print("\n[1] 初始渲染：两栏 + 0 问题")
    check("装配卡片 10 张", page.locator(".mcard").count() == 10)
    check("阅读小节 11 个", page.locator(".sec").count() == 11)
    check("跨阶段手工小节存在", page.locator(".tag.cross").count() >= 1)
    check("核对面板显示全绿", "完全对得上" in page.locator("#issueBody").inner_text())

    print("\n[2] 场景 A：挪动 m4 到 s4，问题出现且可定位")
    page.locator("#btnScenario").click()
    page.locator('[data-scene="move"]').click()
    page.wait_for_selector(".issue.sev-warning")
    issue_text = page.locator("#issueBody").inner_text()
    check("出现跨度漂移", "跨度漂移" in issue_text, issue_text[:120])
    check("影响横幅出现并点名受影响小节", "开关与接线" in page.locator("#impactBar").inner_text())
    check("m4 卡片被定位高亮", page.locator('.mcard[data-mid="m4"].read-located').count() == 1)
    check("阅读小节数量与分节未被挪动改写", page.locator(".sec").count() == 11)
    # 问题点击定位
    page.locator('[data-act="issue-loc"]').first.click()
    check("点击问题后仍正常高亮", page.locator(".mcard.selected, .sec.selected").count() >= 1)

    print("\n[3] 撤销后恢复 0 问题")
    page.locator("#btnUndo").click()
    check("撤销后无问题", "完全对得上" in page.locator("#issueBody").inner_text())
    check("撤销按钮回到禁用态", page.locator("#btnUndo").is_disabled())

    print("\n[4] 场景 B：拆分预览，确认前不写入")
    page.locator("#btnScenario").click()
    page.locator('[data-scene="split"]').click()
    page.wait_for_selector(".modal:not(.hidden) .range-table")
    check("预览弹窗含两个视图的范围表", page.locator(".modal .range-table").count() == 2)
    check("待确认横幅出现", "待确认操作" in page.locator("#pendingBar").inner_text())
    groups_before = page.locator(".gchip").count()
    page.locator("#pendingCancel").click()
    check("取消后子组数不变", page.locator(".gchip").count() == groups_before)
    # 再走一次确认路径
    page.locator("#btnScenario").click()
    page.locator('[data-scene="split"]').click()
    page.wait_for_selector("#pendingApply")
    page.locator("#pendingApply").click()
    check("确认后子组数 +1", page.locator(".gchip").count() == groups_before + 1)

    print("\n[5] 发布固定版本，草稿与已发布独立")
    page.on("dialog", lambda d: d.accept("冒烟测试版本"))
    page.locator("#btnPublish").click()
    page.wait_for_selector(".mode-badge.published")
    check("进入只读已发布模式", "只读" in page.locator("#modeBadge").inner_text())
    check("只读横幅出现", page.locator("#readonlyBar").is_visible())
    check("编辑类按钮禁用", page.locator("#btnAddSection").is_disabled())
    # 切回草稿
    page.select_option("#versionSelect", "draft")
    check("切回草稿后可编辑", not page.locator("#btnAddSection").is_disabled())
    check("草稿保留了拆分后的 3 个子组", page.locator(".gchip").count() == groups_before + 1)

    print("\n[6] 导出 Markdown 与 JSON（拦截下载内容）")
    downloaded = {}
    page.on("download", lambda d: downloaded.update({d.suggested_filename: d.path()}))
    page.locator("#btnExport").click()
    page.locator("#expMd").click()
    page.locator("#btnExport").click()
    page.locator("#expJson").click()
    page.wait_for_timeout(500)
    md_name = [n for n in downloaded if n.endswith(".md")]
    json_name = [n for n in downloaded if n.endswith(".json")]
    check("下载了 Markdown", bool(md_name))
    check("下载了 JSON", bool(json_name))
    if md_name:
        md = pathlib.Path(downloaded[md_name[0]]).read_text(encoding="utf-8")
        check("Markdown 含两个视图章节", "装配视图实际顺序" in md and "阅读视图实际顺序" in md)
        check("Markdown 含跨阶段小节标注", "手工跨阶段" in md)
        check("Markdown 含对照总表", "模块对照总表" in md)
    if json_name:
        payload = json.loads(pathlib.Path(downloaded[json_name[0]]).read_text(encoding="utf-8"))
        check("JSON 含 assemblyView / readingView / issues",
              {"assemblyView", "readingView", "issues"} <= set(payload.keys()))
        check("JSON 阅读小节带层级编号",
              any(s.get("number") == "3" and s.get("level") == 1 for s in payload["readingView"]))

    print("\n[7] 检视器版本对照")
    page.locator('.mcard[data-mid="m1"]').click()
    check("检视器出现对照表", page.locator(".compare-table").count() == 1)

    print("\n[8] localStorage 持久化")
    page.reload()
    page.wait_for_selector(".mcard")
    check("刷新后草稿子组变化仍在", page.locator(".gchip").count() == groups_before + 1)

    check("全程无 JS 错误", not errors, errors)
    browser.close()

failed = [r for r in results if not r[1]]
print("\n========================================")
print("通过 %d / 失败 %d" % (len(results) - len(failed), len(failed)))
sys.exit(1 if failed else 0)
