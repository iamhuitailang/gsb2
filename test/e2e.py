#!/usr/bin/env python3
"""端到端验证: 用无头 Chromium 真实操作页面, 核对需求第 5 条等关键行为。"""
import pathlib
import sys
from playwright.sync_api import sync_playwright

URL = pathlib.Path(__file__).resolve().parent.parent.joinpath("index.html").as_uri()
fails = []


def check(name, cond, detail=""):
    if cond:
        print(f"  ✓ {name}")
    else:
        fails.append(name + (f" —— {detail}" if detail else ""))
        print(f"  ✗ {name} {detail}")


def row(page, sid):
    return page.locator(f"#sample-tbody tr[data-id='{sid}']")


def set_excluded(page, sid, excluded):
    """把指定样本在当前板上设为排除/恢复, 幂等。
    参与中的行按钮文案为“排除”, 已排除的行按钮文案为“恢复”。"""
    def has_restore():
        # 存在“恢复”按钮 = 该行当前正被排除
        return page.locator(
            f"#sample-tbody tr[data-id='{sid}'] button:has-text('恢复')").count() > 0
    currently_excluded = has_restore()
    if currently_excluded == excluded:
        return
    # 当前已排除 -> 想参与就点“恢复”; 当前参与 -> 想排除就点“排除”
    btn_text = "恢复" if currently_excluded else "排除"
    page.locator(f"#sample-tbody tr[data-id='{sid}'] "
                 f"button:has-text('{btn_text}')").click()
    page.wait_for_function(
        """([sid, excluded]) => {
            const r = document.querySelector(`tr[data-id='${sid}']`);
            const btn = r.querySelector("button:not(.danger)");
            return btn.textContent.includes('恢复') === excluded;
        }""",
        arg=[sid, excluded])


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page()
    page.goto(URL)
    page.wait_for_selector("#sample-tbody tr")

    print("初始状态: 课堂示例三条校准样本 + 一条复测")
    check("样本表有 4 行", page.locator("#sample-tbody tr").count() == 4)

    print("A 板: 三样本反推 c=5, a=2, b=3")
    page.click("#tab-A")
    check("c 显示 5", page.text_content("#val-c").strip() == "5")
    check("a 显示 2", page.text_content("#val-a").strip() == "2")
    check("b 显示 3", page.text_content("#val-b").strip() == "3")
    check("秩满徽章", "3 个独立方程 / 3" in page.text_content("#rank-badge"))
    check("(2,1) 预测 12", page.text_content("#pred-output").strip() == "ŷ = 12")
    check("复测样本判定吻合", "吻合" in page.text_content("#holdout-tbody"))
    check("回算差值为 0", "(0)" in page.locator("#sample-tbody").inner_text())

    print("B 板: 默认排除了第三组 (s3), 辅助倍率必须显示无法确定")
    page.click("#tab-B")
    check("b 显示无法确定", page.text_content("#val-b").strip() == "无法确定")
    check("c 仍为 5", page.text_content("#val-c").strip() == "5")
    check("a 仍为 2", page.text_content("#val-a").strip() == "2")
    check("建议补测区出现", page.is_visible("#suggest-box"))
    chip_texts = page.locator("#suggest-chips .chip").all_text_contents()
    check("建议含 x2≠0 的读数对 (0, 1)",
          any("(0, 1)" in t for t in chip_texts), str(chip_texts))
    check("建议芯片括号配对正常", all("）" not in t for t in chip_texts))
    pred = page.text_content("#pred-output")
    check("预测不编造数值, 含自由变量 t", "无法确定" in pred and "t" in pred, pred)
    check("复测验证显示参数不足", "参数不足" in page.text_content("#holdout-tbody"))
    check("关系区显示 c=5, a=2",
          "c = 5" in page.text_content("#relations-list") and
          "a = 2" in page.text_content("#relations-list"))

    print("B 板恢复第三组后立即得到完整参数")
    set_excluded(page, "s3", False)
    check("b 变为 3", page.text_content("#val-b").strip() == "3")
    check("(2,1) 预测恢复为 12", page.text_content("#pred-output").strip() == "ŷ = 12")

    print("切回 A 板: 各自状态独立, A 板从未受影响")
    page.click("#tab-A")
    check("A 板 b 仍是 3", page.text_content("#val-b").strip() == "3")

    print("锁定主口倍率 a=2: B 板只保留 (0,0)->5 与 (0,1)->8 两条 x1=0 的样本")
    page.click("#tab-B")
    set_excluded(page, "s2", True)
    set_excluded(page, "s3", False)
    check("有效样本为 2 个方程 / 3 待求", "2 个独立方程 / 3" in page.text_content("#rank-badge"))
    check("未锁定时主口倍率 a 无法确定（样本全在 x1=0 方向）",
          page.text_content("#val-a").strip() == "无法确定")
    check("此时 c、b 已可定 (5 与 3)",
          page.text_content("#val-c").strip() == "5" and
          page.text_content("#val-b").strip() == "3")
    # 勾选锁定 radio 后数值框自动启用, 再填入板上刻值
    page.check("input[name='lock-kind'][value='a']")
    page.fill("#lock-a-val", "2")
    page.dispatch_event("#lock-a-val", "change")
    check("锁定后 a 显示 2（锁定样式）", page.text_content("#val-a").strip() == "2")
    check("c = 5", page.text_content("#val-c").strip() == "5")
    check("b = 3", page.text_content("#val-b").strip() == "3")
    check("(2,1) 预测 = 12", page.text_content("#pred-output").strip() == "ŷ = 12")
    # 解锁并把 B 板恢复为全部校准样本
    page.check("input[name='lock-kind'][value='']")
    set_excluded(page, "s2", False)
    check("解锁后三参数齐全", page.text_content("#val-b").strip() == "3")

    print("录入一条互相矛盾的复测样本 (1,0)->99, 检查冲突面板与留一排除")
    page.fill("#in-x1", "1")
    page.fill("#in-x2", "0")
    page.fill("#in-y", "99")
    page.click("#entry-form button[type='submit']")
    check("冲突面板出现", page.is_visible("#conflict-panel"))
    check("冲突提到同点冲突", "同点冲突" in page.text_content("#conflict-panel"))
    # 精确排除示值为 99 的误录记录（同点冲突组内）
    page.locator("#conflict-panel li", has_text="99").locator("button").click()
    check("排除后冲突消失", not page.is_visible("#conflict-panel"))
    check("参数恢复 b=3", page.text_content("#val-b").strip() == "3")

    print("持久化: 重开页面（模拟刷新）后状态保留")
    page.reload()
    page.wait_for_selector("#sample-tbody tr")
    check("刷新后样本仍为 5 行", page.locator("#sample-tbody tr").count() == 5)
    page.click("#tab-B")
    check("刷新后 B 板仍处于无冲突可解状态",
          page.text_content("#val-b").strip() == "3")
    check("刷新后排除状态保留（s5 仍被排除）",
          row(page, "s5").locator("button:has-text('恢复')").count() == 1)

    print("恢复课堂示例按钮")
    page.on("dialog", lambda d: d.accept())
    page.click("#btn-reset")
    page.wait_for_timeout(100)
    check("重置后回到 4 行示例", page.locator("#sample-tbody tr").count() == 4)
    page.click("#tab-B")
    check("重置后 B 板重新欠定（默认排除 s3）",
          page.text_content("#val-b").strip() == "无法确定")
    check("重置后锁定状态清空",
          page.locator("input[name='lock-kind'][value='']").is_checked())

    browser.close()

print()
if fails:
    print(f"失败 {len(fails)} 项:")
    for f in fails:
        print(" -", f)
    sys.exit(1)
print("全部端到端检查通过")
