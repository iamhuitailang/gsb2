/*
 * 浏览器端核心流程冒烟（由无头 Chrome 注入执行，非 Node 测试）。
 * 覆盖：30mm 初始读数、独立翻面、翻面读数不变、演示对齐、复位、导出结构。
 * 结果写入 #smoke-result 节点，供 --dump-dom 抓取。
 */
(() => {
  const host = document.createElement("div");
  host.id = "smoke-result";
  document.body.appendChild(host);
  const results = [];
  const ok = (name, cond) => results.push({ name, pass: !!cond });
  const finish = () => { host.textContent = "JSON:" + JSON.stringify(results); };

  try {
    ok("初始测量为 30.00 mm", document.querySelector(".m-item strong").textContent === "30.00 mm");

    const flipBtn = document.querySelector('.canvas-card[data-piece="A"] [data-act="flip"]');
    const sideA = document.querySelector('.canvas-card[data-piece="A"] [data-role="side"]');
    const sideB = document.querySelector('.canvas-card[data-piece="B"] [data-role="side"]');
    flipBtn.click();
    ok("A 翻面显示反面", sideA.textContent.includes("反面"));
    ok("B 仍为正面（视图状态独立）", sideB.textContent.includes("正面"));
    ok("翻面后读数仍 30.00 mm", document.querySelector(".m-item strong").textContent === "30.00 mm");

    document.getElementById("btnDemoAlign").click();
    ok("对齐已确认", window.state.alignment !== null);
    ok("对齐叠加视图显示", !document.getElementById("overlayBox").hidden);
    const report = document.getElementById("pairReport").textContent;
    ok("报告含重合/超差统计", report.includes("容差内重合") && report.includes("无法对齐"));
    ok("朝向按钮对齐后锁定", flipBtn.disabled === true);

    document.getElementById("btnDemoReset").click();
    ok("复位后无半对齐", window.state.alignment === null && window.state.preview === null);
    ok("复位后 A 回正面", sideA.textContent.includes("正面"));
    ok("复位后读数仍 30.00 mm", document.querySelector(".m-item strong").textContent === "30.00 mm");

    let capturedBlob = null;
    URL.createObjectURL = (blob) => { capturedBlob = blob; return "blob:x"; };
    URL.revokeObjectURL = () => {};
    document.getElementById("btnExport").click();
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const json = JSON.parse(reader.result);
        ok("导出含两片版片", json.pieces.length === 2);
        ok("导出测量含 basis 且 30mm", json.measurements[0].basis.distanceMm === 30);
        ok("导出含 8 点轮廓与 4 定位点",
          json.pieces[0].outline.length === 8 && json.pieces[0].refs.length === 4);
        ok("导出含对齐字段与 markers", "alignment" in json && Array.isArray(json.markers));
      } catch (e) {
        results.push({ name: "EXPORT EXCEPTION: " + e.message, pass: false });
      }
      finish();
    };
    reader.readAsText(capturedBlob);
  } catch (e) {
    results.push({ name: "EXCEPTION: " + e.message, pass: false });
    finish();
  }
})();
