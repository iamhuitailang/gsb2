/*
 * 浏览器端冒烟测试（由无头 Chrome 注入执行，非 Node 测试）。
 * 依赖 index.html 在启动后暴露 window.state（仅测试构建时注入）。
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
    const st = window.state;

    /* --- 用标注点建立对齐，再验证删除保护 --- */
    st.markers.push(
      { id: "A:M100", pieceId: "A", x: 20, y: 30 },
      { id: "A:M101", pieceId: "A", x: 50, y: 30 },
      { id: "B:M200", pieceId: "B", x: 15, y: 20 }
    );
    st.measurements.push({
      id: "MS:100", name: "测量X",
      p1: { pieceId: "A", x: 20, y: 30, markerId: "A:M100" },
      p2: { pieceId: "A", x: 50, y: 30, markerId: "A:M101" },
    });
    st.nextMarker = 201;
    st.nextMeasure = 101;
    renderAlignmentSelects();
    renderMeasureList();

    document.getElementById("selA").value = "A:M100";
    document.getElementById("selB").value = "B:M200";
    document.getElementById("btnPreview").click();
    document.getElementById("btnApply").click();
    ok("用标注点建立对齐成功", !!st.alignment && st.alignment.bPointId === "B:M200");

    const delBtn = [...document.querySelectorAll("[data-del]")].find((b) => b.dataset.del === "MS:100");
    delBtn.click();
    ok("删除对齐锚点时弹出保护框", !!document.querySelector(".modal-mask"));
    ok("弹窗后对齐仍存在（不产生半对齐）", st.alignment !== null);

    const dangerBtn = [...document.querySelectorAll(".modal button")]
      .find((b) => b.textContent.includes("解除对齐"));
    dangerBtn.click();
    ok("确认后对齐与预览均清空", st.alignment === null && st.preview === null);
    ok("确认后测量与专属标注点被删除",
      !st.measurements.some((m) => m.id === "MS:100") &&
      !st.markers.some((m) => m.id === "A:M100"));
    ok("内置定位点永不删除", st.pieces[0].refs.length === 4 && st.pieces[1].refs.length === 4);

    /* --- 导出 -> 导入 往返 --- */
    let blob = null;
    URL.createObjectURL = (b) => { blob = b; return "blob:x"; };
    URL.revokeObjectURL = () => {};
    document.getElementById("btnExport").click();
    const beforeCount = st.measurements.length;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        const file = new File([JSON.stringify(data)], "x.json", { type: "application/json" });
        const RealReader = window.FileReader;
        window.FileReader = function () {
          const inst = new RealReader();
          inst.readAsText = () => {
            Object.defineProperty(inst, "result", { value: JSON.stringify(data) });
            inst.onload();
          };
          return inst;
        };
        document.getElementById("fileInput").onchange({ target: { files: [file], value: "" } });
        window.FileReader = RealReader;

        ok("导入后两片版片还原", window.state.pieces.length === 2);
        ok("导入后测量数量一致", window.state.measurements.length === beforeCount);
        ok("导入后 30mm 读数保持", document.querySelector(".m-item strong").textContent === "30.00 mm");
        ok("导入后定位点数量保持", window.state.pieces[0].refs.length === 4);
      } catch (e) {
        results.push({ name: "ROUNDTRIP EXCEPTION: " + e.message, pass: false });
      }
      finish();
    };
    reader.readAsText(blob);
  } catch (e) {
    results.push({ name: "EXCEPTION: " + e.message, pass: false });
    finish();
  }
})();
