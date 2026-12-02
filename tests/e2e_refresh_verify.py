#!/usr/bin/env python3
"""
e2e_refresh_verify.py — A/B 提示音试听台的浏览器端到端核验（Playwright，无应用依赖）。

覆盖需求里最容易被人工漏掉的几条不变量：
  1. 固定 8 轮演示种子 20261203（4A/4B）；
  2. 答完前 3 轮 → 刷新 → 回到第 4 轮，前 3 个答案原样保留，
     且第 4 轮起（及整份计划）与「同一固定种子一口气跑完」的答卷逐轮一致；
  3. 揭晓前复核界面没有任何真实 X 来源；锁定后才出现 data-truth，且与计划一致；
     锁定答卷在答题路由被重定向、只能另开新测试；
  4. 模拟换听者：两张答卷 id/种子/计划/答案独立；
  5. 中途放弃留下永久标记、阻止续填、partial 答案保留且状态为 abandoned；
  6. 复核视图 完成/未答/主动跳过 三类计数与筛选正确；含未答轮也可锁定；
  7. 程序合成的 A/B 声音经 OfflineAudioContext 渲染后均有能量，且 A 比 B 更亮。

运行：python3 tests/e2e_refresh_verify.py   （需要 pip install playwright 与缓存浏览器）
截图输出到 tests/screenshots/。
"""
from __future__ import annotations

import json
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHOTS = ROOT / "tests" / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)

STORAGE_KEY = "ab-cue-listening-test-v1"
FIXED_SEED = 20261203
SCRIPT_CHOICES = ["A", "B", "A", "B", "A", "B", "A", "B"]

CHECKS: list[tuple[str, bool, str]] = []
CONSOLE_ERRORS: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    CHECKS.append((name, bool(cond), detail))
    print(f"[{'PASS' if cond else 'FAIL'}] {name}" + (f" — {detail}" if detail and not cond else ""))


def free_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def wait_server(port: int, timeout: float = 12.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/index.html", timeout=1) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError("静态服务器未就绪")


def read_state(page) -> dict:
    return page.evaluate(
        f"() => JSON.parse(localStorage.getItem('{STORAGE_KEY}') || '{{}}')"
    )


def sole_sheet(page) -> dict:
    st = read_state(page)
    sheets = st.get("sheets", {})
    assert len(sheets) == 1, f"期望 1 张答卷，实际 {len(sheets)}"
    return next(iter(sheets.values()))


def play_all_three(page, round_index: int) -> None:
    """按协议顺序播放当前轮的 A、B、X（每次点击后等调度落盘）。"""
    for clip in ("A", "B", "X"):
        page.click(f'[data-action="play"][data-clip="{clip}"]')
        page.wait_for_timeout(320)


def answer_current(page, choice: str) -> None:
    page.click(f'[data-action="choose"][data-choice="{choice}"]')
    page.wait_for_timeout(120)


def goto_home(page) -> None:
    page.click(".site-header .brand")
    page.wait_for_selector(".home-view")


def start_demo(page, listener: str) -> None:
    page.fill("#listener-name", listener)
    page.click('[data-action="start-demo"]')
    page.wait_for_selector(".test-view")
    page.wait_for_timeout(200)


def create_custom(page, listener: str, seed: str | None, rounds: str = "8") -> None:
    page.fill("#listener-name", listener)
    page.select_option("#rounds-select", rounds)
    if seed is not None:
        page.fill("#seed-input", seed)
    else:
        page.fill("#seed-input", "")
    page.click("#btn-create-custom")
    page.wait_for_selector(".test-view")
    page.wait_for_timeout(200)


def stat_value(page, key: str) -> str:
    return page.locator(f'[data-count="{key}"] .stat-value').inner_text().strip()


def scenario_refresh_equivalence(browser, base_url: str) -> dict:
    """需求第 5 条：前 3 轮 + 刷新 + 跑完，对比同种子连续跑完。"""
    print("\n=== 场景 1：固定演示 · 前 3 轮后刷新 · 双跑顺序比对 ===")
    ctx = browser.new_context(viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    page.on("console", lambda m: CONSOLE_ERRORS.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: CONSOLE_ERRORS.append("PAGEERROR: " + str(e)))

    page.goto(base_url + "/")
    page.wait_for_selector(".home-view")
    page.screenshot(path=str(SHOTS / "00-home.png"), full_page=True)

    start_demo(page, "核验-中断续跑")
    page.screenshot(path=str(SHOTS / "01-test-round1.png"))

    # 答前 3 轮，每轮听完 A/B/X 再给脚本化判断，然后进入下一轮。
    for i in range(3):
        pos = page.locator(".test-round-pos").inner_text()
        check(f"中断跑第 {i+1} 轮起始位置", f"第 {i+1} / 8 轮" in pos, pos)
        play_all_three(page, i)
        answer_current(page, SCRIPT_CHOICES[i])
        page.click('[data-action="next-round"]')
        page.wait_for_timeout(180)

    pos4 = page.locator(".test-round-pos").inner_text()
    check("答完前 3 轮后停在第 4 轮", "第 4 / 8 轮" in pos4, pos4)
    page.screenshot(path=str(SHOTS / "02-round4-before-reload.png"))

    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector(".test-view")
    page.wait_for_timeout(300)
    pos4r = page.locator(".test-round-pos").inner_text()
    check("刷新后回到第 4 轮（原轮次恢复）", "第 4 / 8 轮" in pos4r, pos4r)

    st = read_state(page)
    sid = page.evaluate("() => location.hash.split('/').pop()")
    sheet_int = st["sheets"][sid]
    check("刷新后 currentIndex=3（第 4 轮，0 基）", sheet_int["currentIndex"] == 3, str(sheet_int["currentIndex"]))
    check(
        "前 3 轮答案刷新后原样保留",
        [r["choice"] for r in sheet_int["rounds"][:3]] == SCRIPT_CHOICES[:3],
        json.dumps([r["choice"] for r in sheet_int["rounds"][:3]], ensure_ascii=False),
    )
    check("前 3 轮均为 answered", all(r["status"] == "answered" for r in sheet_int["rounds"][:3]))
    check("刷新没有重新抽 X 身份（计划仍是固定标准计划）", sheet_int["seed"] == FIXED_SEED)

    # 继续答完第 4–8 轮。
    for i in range(3, 8):
        play_all_three(page, i)
        answer_current(page, SCRIPT_CHOICES[i])
        if i < 7:
            page.click('[data-action="next-round"]')
            page.wait_for_timeout(150)
        else:
            page.click('[data-action="open-review"]')
    page.wait_for_selector(".review-view")
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / "03-review-before-lock.png"), full_page=True)

    sheet_int = read_state(page)["sheets"][sid]
    int_plan = sheet_int["plan"]
    int_choices = [r["choice"] for r in sheet_int["rounds"]]
    check("中断跑 8 轮答案与脚本一致", int_choices == SCRIPT_CHOICES, str(int_choices))
    sides = [p["xSide"] for p in int_plan]
    check("固定演示含 4A/4B", sorted(sides) == ["A", "A", "A", "A", "B", "B", "B", "B"], str(sides))

    # 揭晓前界面不得出现真相。
    check("锁定前 DOM 中没有 data-truth 真相标记", page.locator("[data-truth]").count() == 0)
    review_text = page.locator(".review-view").inner_text()
    check("锁定前界面不显示『真实 X =』", "真实 X =" not in review_text)
    check("复核视图显示三类计数入口", all(
        page.locator(f'[data-count="{k}"]').count() == 1 for k in ("answered", "pending", "skipped", "total")
    ))
    check("答完 8 轮后计数 完成=8 / 未答=0 / 跳过=0",
          stat_value(page, "answered") == "8" and stat_value(page, "pending") == "0"
          and stat_value(page, "skipped") == "0",
          f"{stat_value(page,'answered')}/{stat_value(page,'pending')}/{stat_value(page,'skipped')}")

    # 锁定 → 揭晓。
    page.click('[data-action="lock-ask"]')
    page.wait_for_selector(".modal-card")
    page.click('[data-action="lock-confirm"]')
    page.wait_for_selector("[data-truth]")
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / "04-review-locked.png"), full_page=True)

    dom_truth = page.evaluate(
        "() => Array.from(document.querySelectorAll('[data-truth]')).map(e => e.dataset.truth)"
    )
    check("锁定后每轮显示真实 X，且与冻结计划逐轮一致", dom_truth == sides, f"dom={dom_truth} plan={sides}")
    check("锁定后界面出现 A/B 两版声音揭晓说明", "清亮金属铃" in page.locator(".reveal-panel").inner_text()
          and "柔和暖音" in page.locator(".reveal-panel").inner_text())
    score_text = stat_value(page, "score")
    expected_correct = sum(1 for i in range(8) if SCRIPT_CHOICES[i] == sides[i])
    check("锁定后成绩统计正确", score_text == f"{expected_correct} / 8", f"score={score_text} expected={expected_correct}/8")
    conf_text = page.locator(".conformance").inner_text()
    check("固定演示顺序核验面板显示与标准计划一致", "与标准固定计划逐轮一致" in conf_text and "一致" in conf_text)

    # 导出该答卷 JSON 的下载链路（含完整计划/答案/流水）。
    export_file = SHOTS / "export-sheet.json"
    with page.expect_download() as dl_info:
        page.click('[data-action="export-sheet"]')
    dl_info.value.save_as(str(export_file))
    export_data = json.loads(export_file.read_text(encoding="utf-8"))
    check("锁定复核页可导出答卷 JSON 且内容完整",
          export_data.get("format") == "ab-cue-sheet"
          and len(export_data["sheet"]["plan"]) == 8
          and export_data["demoConformance"]["planMatchesCanonical"] is True,
          export_file.name)

    # 锁定答卷在答题路由被重定向回复核，且没有任何判断按钮。
    page.evaluate(f"() => {{ location.hash = '#/test/{sid}'; }}")
    page.wait_for_selector(".review-view")
    page.wait_for_timeout(200)
    check("锁定答卷访问答题路由被重定向到复核", "review" in page.evaluate("() => location.hash"))
    check("锁定后页面没有判断按钮", page.locator('[data-action="choose"]').count() == 0)
    check("锁定后没有播放按钮之外的可写入口（跳过/选择均不存在）",
          page.locator('[data-action="skip-ask"]').count() == 0)

    # 从锁定答卷另开一张新测试 → 新 id、独立记录。
    page.click('[data-action="new-from-locked"]')
    page.wait_for_selector(".test-view")
    new_hash = page.evaluate("() => location.hash")
    new_sid = new_hash.split("/").pop()
    st2 = read_state(page)
    check("锁定后只能另开新测试：生成了新答卷 id", new_sid != sid and new_sid in st2["sheets"])
    check("新答卷与锁定答卷是两条独立记录", sid in st2["sheets"] and new_sid != sid)
    page.screenshot(path=str(SHOTS / "05-new-sheet-after-lock.png"))
    ctx.close()

    # ---- 对照：同一固定种子一口气跑完（全新浏览器上下文 = 全新 localStorage）----
    ctx2 = browser.new_context(viewport={"width": 1366, "height": 900})
    p2 = ctx2.new_page()
    p2.on("console", lambda m: CONSOLE_ERRORS.append("[continuous] " + m.text) if m.type == "error" else None)
    p2.on("pageerror", lambda e: CONSOLE_ERRORS.append("[continuous] PAGEERROR: " + str(e)))
    p2.goto(base_url + "/")
    p2.wait_for_selector(".home-view")
    start_demo(p2, "核验-连续跑完")
    for i in range(8):
        play_all_three(p2, i)
        answer_current(p2, SCRIPT_CHOICES[i])
        if i < 7:
            p2.click('[data-action="next-round"]')
            p2.wait_for_timeout(120)
        else:
            p2.click('[data-action="open-review"]')
    p2.wait_for_selector(".review-view")
    cont = sole_sheet(p2)
    check("连续跑：种子同为固定值", cont["seed"] == FIXED_SEED)
    check("双跑：整份轮次计划（X 身份 + 每轮动机种子）完全一致",
          cont["plan"] == int_plan,
          json.dumps({"int": int_plan, "cont": cont["plan"]}, ensure_ascii=False)[:600])
    check("双跑：第 4 轮起（index 3..7）顺序一致",
          [p["xSide"] for p in int_plan[3:]] == [p["xSide"] for p in cont["plan"][3:]])
    check("双跑：8 个判断完全一致", [r["choice"] for r in cont["rounds"]] == SCRIPT_CHOICES)
    # 试听流水的片段序列也应一致（脚本都是 A→B→X）。
    int_seq = [[e["clip"] for e in r["playEvents"]] for r in sheet_int["rounds"]]
    cont_seq = [[e["clip"] for e in r["playEvents"]] for r in cont["rounds"]]
    check("双跑：每轮试听片段顺序一致（A→B→X）", int_seq == cont_seq, json.dumps(cont_seq))
    ctx2.close()
    return {"interrupted": sheet_int, "continuous": cont}


def scenario_listener_switch_and_abandon(browser, base_url: str) -> None:
    """需求第 3 条：换听者独立；中途放弃留标记、不可混填/代填。"""
    print("\n=== 场景 2：换听者独立 · 中途放弃标记隔离 ===")
    ctx = browser.new_context(viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    page.on("console", lambda m: CONSOLE_ERRORS.append("[abandon] " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: CONSOLE_ERRORS.append("[abandon] PAGEERROR: " + str(e)))
    page.goto(base_url + "/")
    page.wait_for_selector(".home-view")

    create_custom(page, "听者甲", "111001")
    sid_a = page.evaluate("() => location.hash.split('/').pop()")
    # 答完前两轮，进入第 3 轮后暂停并放弃。
    for i in range(2):
        play_all_three(page, i)
        answer_current(page, "A")
        page.click('[data-action="next-round"]')
        page.wait_for_timeout(150)
    page.click('[data-action="pause"]')
    page.wait_for_selector(".pause-panel")
    page.screenshot(path=str(SHOTS / "06-pause-panel.png"))
    page.click('[data-action="ask-abandon"]')
    page.wait_for_selector(".modal-card")
    page.fill("#abandon-note", "e2e 模拟同事中途离开")
    page.click('[data-action="abandon-confirm"]')
    page.wait_for_selector(".banner--abandon")
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / "07-abandoned-review.png"), full_page=True)

    st = read_state(page)
    sa = st["sheets"][sid_a]
    check("放弃：abandonedAt 已记录", bool(sa.get("abandonedAt")))
    check("放弃：标记停在第 3 轮（答完 2 轮后所在轮）", sa.get("abandonRound") == 3, str(sa.get("abandonRound")))
    check("放弃：当前轮留下 abandonedHere 标记", sa["rounds"][2].get("abandonedHere") is True)
    check("放弃：原因备注保留", sa.get("abandonNote") == "e2e 模拟同事中途离开")
    check("放弃：前 2 轮答案保留", [r["choice"] for r in sa["rounds"][:2]] == ["A", "A"])
    check("放弃：复核计数 完成=2 / 未答=6 / 跳过=0",
          stat_value(page, "answered") == "2" and stat_value(page, "pending") == "6"
          and stat_value(page, "skipped") == "0",
          f"{stat_value(page,'answered')}/{stat_value(page,'pending')}/{stat_value(page,'skipped')}")
    state_name = page.evaluate(
        "(id) => window.AB_CORE.sheetState(JSON.parse(localStorage.getItem('ab-cue-listening-test-v1')).sheets[id])",
        sid_a,
    )
    check("放弃：core 派生状态为 abandoned", state_name == "abandoned", state_name)
    blocked = page.evaluate(
        "(id) => window.AB_CORE.isEditingBlocked(JSON.parse(localStorage.getItem('ab-cue-listening-test-v1')).sheets[id])",
        sid_a,
    )
    check("放弃：答卷进入写保护", blocked is True)

    # 首页卡片呈现放弃分组与标记。
    page.click(".review-topbar a[href='#/']")
    page.wait_for_selector(".home-view")
    check("首页出现已放弃卡片", page.locator(".sheet-card--abandoned").count() == 1)
    check("首页卡片含放弃标记文案", "中途放弃标记" in page.locator(".sheet-card--abandoned").inner_text())
    page.screenshot(path=str(SHOTS / "08-home-abandoned.png"), full_page=True)

    # 试图直接打开放弃答卷的答题路由 → 被重定向回复核。
    page.evaluate(f"() => {{ location.hash = '#/test/{sid_a}'; }}")
    page.wait_for_selector(".review-view")
    page.wait_for_timeout(200)
    check("放弃答卷不能继续作答（重定向复核）", page.locator(".test-view").count() == 0
          and page.locator(".banner--abandon").count() == 1)

    # 换一位听者：新建独立答卷。
    goto_home(page)
    create_custom(page, "听者乙", "222002")
    sid_b = page.evaluate("() => location.hash.split('/').pop()")
    st = read_state(page)
    sb = st["sheets"][sid_b]
    check("换听者：生成不同答卷 id", sid_b != sid_a and len(st["sheets"]) == 2)
    check("换听者：种子各自独立（111001 vs 222002）", sa["seed"] == 111001 and sb["seed"] == 222002)
    check("换听者：轮次计划独立且不同", sb["plan"] != sa["plan"])
    check("换听者：新答卷全部未答、没有继承甲的答案",
          all(r["status"] == "pending" and r["choice"] is None for r in sb["rounds"]))
    check("换听者：甲的放弃答卷答案未被改动", st["sheets"][sid_a]["rounds"][0]["choice"] == "A"
          and bool(st["sheets"][sid_a]["abandonedAt"]))
    page.screenshot(path=str(SHOTS / "09-listener-switch.png"))
    ctx.close()


def scenario_review_categories_and_audio(browser, base_url: str) -> None:
    """需求第 4 条 + 声音程序生成核验：三类筛选、含未答锁定、音频特征。"""
    print("\n=== 场景 3：复核三类筛选 · 含未答锁定 · 合成声音核验 ===")
    ctx = browser.new_context(viewport={"width": 1366, "height": 900})
    page = ctx.new_page()
    page.on("console", lambda m: CONSOLE_ERRORS.append("[review] " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: CONSOLE_ERRORS.append("[review] PAGEERROR: " + str(e)))
    page.goto(base_url + "/")
    page.wait_for_selector(".home-view")
    start_demo(page, "分类复核员")

    # 第 1 轮正常作答，第 2 轮主动跳过，其余不动。
    play_all_three(page, 0)
    answer_current(page, "A")
    page.click('[data-action="next-round"]')
    page.wait_for_timeout(150)
    play_all_three(page, 1)
    page.click('[data-action="skip-ask"]')
    page.wait_for_selector('[data-action="skip-confirm"]')
    page.click('[data-action="skip-confirm"]')
    page.wait_for_timeout(150)
    check("跳过第 2 轮后出现撤回入口", page.locator('[data-action="undo-skip"]').count() == 1)

    page.click('[data-action="open-review"]')
    page.wait_for_selector(".review-view")
    check("复核计数 完成=1 / 未答=6 / 主动跳过=1 / 总=8",
          (stat_value(page, "answered"), stat_value(page, "pending"),
           stat_value(page, "skipped"), stat_value(page, "total")) == ("1", "6", "1", "8"),
          f"{stat_value(page,'answered')}/{stat_value(page,'pending')}/{stat_value(page,'skipped')}/{stat_value(page,'total')}")

    def rows():
        return page.locator(".review-row").count()

    page.click('[data-action="filter"][data-filter="answered"]')
    check("筛选「完成」只列 1 行", rows() == 1, f"rows={rows()}")
    page.click('[data-action="filter"][data-filter="skipped"]')
    check("筛选「主动跳过」只列 1 行且带跳过徽章",
          rows() == 1 and "主动跳过" in page.locator(".review-row").inner_text())
    page.click('[data-action="filter"][data-filter="pending"]')
    check("筛选「未答」列 6 行", rows() == 6, f"rows={rows()}")
    page.click('[data-action="filter"][data-filter="all"]')
    check("筛选「全部」列 8 行", rows() == 8, f"rows={rows()}")
    page.screenshot(path=str(SHOTS / "10-review-filters.png"), full_page=True)

    # 有 6 轮未答也允许锁定整卷；锁定后真相全显，跳过/未答轮显示对应结果。
    # .lock-warning 是 flex 容器且数字包在 <b> 里，inner_text 可能按布局项插入换行，
    # 所以用 text_content + 去空白做匹配。
    warning_norm = re.sub(r"\s+", "", page.locator(".lock-warning").text_content() or "")
    check("锁定面板提示还有 6 轮未答", "还有6轮处于「未答」" in warning_norm, warning_norm[:100])
    page.click('[data-action="lock-ask"]')
    page.wait_for_selector(".modal-card")
    page.click('[data-action="lock-confirm"]')
    page.wait_for_selector("[data-truth]")
    check("含未答轮也能锁定并显示 8 个真实答案", page.locator("[data-truth]").count() == 8)
    body = page.locator(".review-view").inner_text()
    check("跳过轮显示『主动跳过 · 未判对错』", "主动跳过 · 未判对错" in body)
    check("未答轮显示『未答 · 未判对错』", "未答 · 未判对错" in body)
    page.screenshot(path=str(SHOTS / "11-locked-with-pending.png"), full_page=True)

    # 音频：离线渲染 A/B 同一动机种子，确认都发声且 A 频谱质心更高（更亮）。
    stats = page.evaluate(
        "async () => {"
        "  const seed = window.AB_CORE.canonicalDemoPlan()[0].motifSeed;"
        "  const [a, b] = await Promise.all([window.AB_AUDIO.stats('A', seed), window.AB_AUDIO.stats('B', seed)]);"
        "  return { seed, a, b };"
        "}"
    )
    print("  音频特征:", json.dumps(stats, ensure_ascii=False))
    check("A 版离线渲染有足够能量（RMS>0.01）", stats["a"]["rms"] > 0.01, f"rms={stats['a']['rms']:.4f}")
    check("B 版离线渲染有足够能量（RMS>0.01）", stats["b"]["rms"] > 0.01, f"rms={stats['b']['rms']:.4f}")
    check("A 版频谱质心高于 B 版（A 更亮、B 更暗）",
          stats["a"]["centroid"] > stats["b"]["centroid"] * 1.05,
          f"A={stats['a']['centroid']:.0f}Hz B={stats['b']['centroid']:.0f}Hz")

    # 实时播放路径：直接驱动引擎播放当前锁定卷第 1 轮 A，确认 AudioContext 与调度节点正常。
    live = page.evaluate(
        "async () => {"
        "  const st = window.AB_APP.getState();"
        "  const id = location.hash.split('/').pop();"
        "  const sheet = st.sheets[id];"
        "  const info = await window.AB_AUDIO.playClip(sheet, 0, 'A');"
        "  await new Promise(r => setTimeout(r, 250));"
        "  return { info, ctxState: window.AB_AUDIO.ctx ? window.AB_AUDIO.ctx.state : null,"
        "          nodes: window.AB_AUDIO.nodes.length };"
        "}"
    )
    print("  实时播放:", json.dumps(live, ensure_ascii=False))
    check("实时引擎完成调度且产生音频节点", bool(live.get("info", {}).get("durationMs")) and live["nodes"] > 0,
          json.dumps(live, ensure_ascii=False))
    check("实时 AudioContext 处于 running（自动播放策略已放行）", live["ctxState"] == "running", str(live.get("ctxState")))
    # X 解析路径与 A/B 同源：直接验证引擎播放函数对 plan 行的 side 解析不依赖 UI。
    x_side = page.evaluate(
        "() => { const s = window.AB_APP.getState(); const id = location.hash.split('/').pop();"
        " const sheet = s.sheets[id]; return sheet.plan[0].xSide; }"
    )
    check("当前锁定答卷第 1 轮真相可经状态层读取（导出/复核同源）", x_side in ("A", "B"), str(x_side))
    ctx.close()


def scenario_mobile_layout(browser, base_url: str) -> None:
    """窄屏（390px）布局：无横向溢出，播放/判断触控可用，截图留档。"""
    print("\n=== 场景 4：移动端窄屏布局与触控 ===")
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    page = ctx.new_page()
    page.on("pageerror", lambda e: CONSOLE_ERRORS.append("[mobile] PAGEERROR: " + str(e)))
    page.goto(base_url + "/")
    page.wait_for_selector(".home-view")
    page.screenshot(path=str(SHOTS / "mobile-home.png"), full_page=True)
    delta_home = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    check("移动端首页无横向溢出", delta_home <= 2, f"scrollWidth-innerWidth={delta_home}")

    start_demo(page, "手机同事")
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / "mobile-test.png"), full_page=True)
    delta_test = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    check("移动端答题页无横向溢出", delta_test <= 2, f"delta={delta_test}")

    for clip in ("A", "B", "X"):
        page.click(f'[data-action="play"][data-clip="{clip}"]')
        page.wait_for_timeout(200)
    page.click('[data-action="choose"][data-choice="A"]')
    page.wait_for_timeout(150)
    check("移动端窄屏可完成试听与判断（选中态出现）",
          page.locator('.choice-btn--a.is-selected').count() == 1)
    page.screenshot(path=str(SHOTS / "mobile-answered.png"), full_page=True)
    ctx.close()


def main() -> int:
    port = free_port()
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"],
        cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        wait_server(port)
        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=["--autoplay-policy=no-user-gesture-required", "--disable-background-timer-throttling"],
            )
            try:
                scenario_refresh_equivalence(browser, base_url)
                scenario_listener_switch_and_abandon(browser, base_url)
                scenario_review_categories_and_audio(browser, base_url)
                scenario_mobile_layout(browser, base_url)
            finally:
                browser.close()
    except Exception as exc:  # 场景级异常也要给出失败结论
        check("E2E 脚本执行无异常", False, f"{type(exc).__name__}: {exc}")
        import traceback
        traceback.print_exc()
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except Exception:
            server.kill()

    serious_console = [e for e in CONSOLE_ERRORS if "favicon" not in e.lower()]
    if serious_console:
        check("浏览器控制台无应用报错", False, " | ".join(serious_console[:5]))
    else:
        check("浏览器控制台无应用报错", True, f"收集到 {len(CONSOLE_ERRORS)} 条 error 级日志")

    passed = sum(1 for _, ok, _ in CHECKS if ok)
    failed = len(CHECKS) - passed
    print("\n" + "=" * 64)
    print(f"E2E 核验结果：{passed} 通过 / {failed} 失败，共 {len(CHECKS)} 项")
    if failed:
        print("失败项：")
        for name, ok, detail in CHECKS:
            if not ok:
                print(f"  - {name} {('— ' + detail) if detail else ''}")
    print("截图目录：", SHOTS)
    print("=" * 64)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
