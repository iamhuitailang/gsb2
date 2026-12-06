/* 锁定跟随：以触发滚动的窗格当前小节为对应位置，驱动其他窗格对齐。
   目标材料缺少该小节时标记断点，该窗格保留独立滚动。 */
window.ScrollSync = (function () {
  const BREAKPOINT_CLASS = "breakpoint";

  function allLeafDocEls() {
    return Array.from(Render.getWorkspace().querySelectorAll(".doc-scroll[data-leaf-id]"));
  }

  /* sourceLeafId：正在滚动的窗格；sectionId：它当前所在小节 */
  function follow(sourceLeafId, sectionId) {
    if (!sectionId) return;
    for (const docEl of allLeafDocEls()) {
      const leafId = docEl.dataset.leafId;
      if (leafId === sourceLeafId) {
        docEl.classList.remove(BREAKPOINT_CLASS);
        highlightHeading(docEl, sectionId);
        continue;
      }
      const hasSection = !!docEl.querySelector(`h2[data-section-id="${sectionId}"]`);
      if (hasSection) {
        docEl.classList.remove(BREAKPOINT_CLASS);
        Render.programScroll(leafId, sectionId);
        highlightHeading(docEl, sectionId);
      } else {
        // 断点：提示并保留该窗格的独立滚动能力
        docEl.classList.add(BREAKPOINT_CLASS);
      }
    }
  }

  /* 锁定状态变化或重渲染后，依据各窗格当前小节重新计算断点标记 */
  function refreshBreakpointMarks() {
    const docs = allLeafDocEls();
    // 以选中窗格（或第一个窗格）的小节为基准
    const selectedId = State.state.selectedLeafId;
    const base = docs.find(d => d.dataset.leafId === selectedId) || docs[0];
    if (!base) return;
    const baseLeaf = Tree.findNode(State.state.root, base.dataset.leafId);
    const sectionId = baseLeaf && baseLeaf.sectionId;
    if (!sectionId) {
      docs.forEach(d => d.classList.remove(BREAKPOINT_CLASS));
      return;
    }
    for (const docEl of docs) {
      if (docEl === base) {
        docEl.classList.remove(BREAKPOINT_CLASS);
        continue;
      }
      const has = !!docEl.querySelector(`h2[data-section-id="${sectionId}"]`);
      docEl.classList.toggle(BREAKPOINT_CLASS, !has);
    }
  }

  function highlightHeading(docEl, sectionId) {
    docEl.querySelectorAll("h2.active").forEach(h => h.classList.remove("active"));
    const h = docEl.querySelector(`h2[data-section-id="${sectionId}"]`);
    if (h) h.classList.add("active");
  }

  function clearAllBreakpoints() {
    allLeafDocEls().forEach(d => d.classList.remove(BREAKPOINT_CLASS));
  }

  return { follow, refreshBreakpointMarks, clearAllBreakpoints };
})();
