export function fixture({ config, stage, button, report, metric }) {
  const unit = config.unit;
  const figure = document.createElement('figure');
  const caption = document.createElement('figcaption');
  figure.append(caption);
  stage.append(figure);

  // 当前视图意图: 样张编号、倍率、是否处于逆光对照。
  const view = { sample: 0, magnification: 1, compare: false };
  let widthKind = window.innerWidth < 600 ? 'small' : 'wide';
  let pairState = 'single'; // single | waiting | ready | cancelled

  // 每次提交视图都拿到新的计划编号; 异步回调只允许最后一个计划落画面,
  // 旧样张、旧对照、取消前的请求即使晚到也一律丢弃。
  let planSeq = 0;
  let currentPlan = null;

  // 页面上当前挂载的节点(节点本身同时保存在缓存里, 切换回来直接移动节点, 不重新请求)。
  let mainNode = null;
  let backNode = null;
  let waitNode = null;

  // URL -> 已解码的 Image 节点。同一 URL 的并发加载合并为同一个 Promise。
  const decoded = new Map();
  const inflight = new Map();

  function source(width, id, side) {
    return '/sample-' + width + '.png?sample=' + id + '&side=' + side + '&zoom=' + view.magnification;
  }

  function acquire(url, alt) {
    const hit = decoded.get(url);
    if (hit) return Promise.resolve(hit);
    const pending = inflight.get(url);
    if (pending) return pending;
    const promise = new Promise((resolve, reject) => {
      const img = new Image();
      img.alt = alt;
      img.decoding = 'async';
      img.src = url;
      img.decode().then(() => {
        decoded.set(url, img);
        inflight.delete(url);
        resolve(img);
      }).catch((error) => {
        inflight.delete(url);
        reject(error);
      });
    });
    inflight.set(url, promise);
    return promise;
  }

  function removeNode(node) {
    if (node && node.parentNode === figure) figure.removeChild(node);
  }

  function showWait() {
    if (!waitNode) {
      waitNode = document.createElement('div');
      waitNode.id = 'pair-wait';
      waitNode.className = 'pair-wait';
      waitNode.setAttribute('role', 'status');
      waitNode.setAttribute('aria-busy', 'true');
      waitNode.textContent = '逆光对照等待载入，可继续切换样张或结束对照';
    }
    if (waitNode.parentNode !== figure) figure.insertBefore(waitNode, caption);
  }

  function clearCompareDom() {
    removeNode(waitNode);
    waitNode = null;
    removeNode(backNode);
    backNode = null;
  }

  function applyCaption(plan, node) {
    caption.textContent = unit + ' ' + plan.sample + ' · ' + node.naturalWidth + 'px';
  }

  // 提交一次视图: 立刻给出可观察的加载/等待状态, 再按计划取图。
  function commit() {
    const plan = {
      id: ++planSeq,
      sample: view.sample,
      zoom: view.magnification,
      width: widthKind,
      compare: view.compare,
      frontUrl: source(widthKind, view.sample, 'front'),
      backUrl: view.compare ? source(widthKind, view.sample, 'back') : null,
    };
    currentPlan = plan;

    const waiting = plan.compare && pairState === 'waiting';
    report(
      plan.compare
        ? '逆光对照等待载入：' + unit + ' ' + plan.sample + '（普通光与逆光配对）'
        : pairState === 'cancelled'
          ? '已结束对照 · ' + unit + ' ' + plan.sample + ' 保留普通光'
          : '读取 ' + unit + ' ' + plan.sample,
      {
        selected: plan.sample,
        state: 'loading',
        version: plan.id,
        width: plan.width,
        paired: plan.compare ? 'true' : 'false',
        cancelled: pairState === 'cancelled' ? 'true' : 'false',
        phase: plan.compare ? 'pair' : 'single',
        pairState: waiting ? 'waiting' : pairState,
      },
    );

    if (!plan.compare) {
      // 取消/普通光: 同步撤下逆光与等待位, 旧请求之后结束也无法再插回来。
      clearCompareDom();
      acquire(plan.frontUrl, unit + '图像').then((node) => {
        if (currentPlan !== plan) return;
        metric('apply-image', () => {
          if (mainNode !== node) {
            removeNode(mainNode);
            mainNode = node;
          }
          node.style.width = (plan.zoom * 88) + '%';
          if (node.parentNode !== figure) {
            figure.insertBefore(node, backNode || waitNode || caption);
          }
          applyCaption(plan, node);
        });
        report('画面 ' + plan.sample + ' 已到达', {
          shown: plan.sample,
          selected: view.sample,
          width: node.naturalWidth,
          state: 'ready',
          imageVersion: plan.id,
          paired: 'false',
          cancelled: pairState === 'cancelled' ? 'true' : 'false',
          pairState: pairState === 'cancelled' ? 'cancelled' : 'single',
        });
      }).catch(() => {
        if (currentPlan === plan) report('图像读取失败', { state: 'error' });
      });
      return;
    }

    // 对照: 先展示可继续操作的等待位; 普通光与逆光都解码完成后,
    // 在同一个同步任务里原子替换, 任何时刻都不会出现跨样张/跨光路的错配一对。
    showWait();
    const frontReady = acquire(plan.frontUrl, unit + '图像');
    const backReady = acquire(plan.backUrl, '逆光 ' + unit);
    Promise.all([frontReady, backReady]).then(([front, back]) => {
      if (currentPlan !== plan || !view.compare) return;
      pairState = 'ready';
      metric('apply-pair', () => {
        if (mainNode !== front) {
          removeNode(mainNode);
          mainNode = front;
        }
        front.style.width = (plan.zoom * 88) + '%';
        if (front.parentNode !== figure) figure.insertBefore(front, waitNode || backNode || caption);
        removeNode(waitNode);
        waitNode = null;
        if (backNode !== back) {
          removeNode(backNode);
          backNode = back;
        }
        if (back.parentNode !== figure) figure.insertBefore(back, caption);
        applyCaption(plan, front);
      });
      report('两幅图已载入', {
        reverse: plan.sample,
        shown: plan.sample,
        selected: view.sample,
        width: front.naturalWidth,
        state: 'ready',
        imageVersion: plan.id,
        paired: 'true',
        cancelled: 'false',
        pairState: 'ready',
      });
    }).catch(() => {
      if (currentPlan !== plan || !view.compare) return;
      pairState = 'waiting';
      report('对照图像读取失败，可继续切换样张或重试对照', {
        selected: plan.sample, state: 'error', paired: 'true', pairState: 'error',
      });
    });
  }

  button('one', '读取样本1', () => {
    view.sample = 1;
    pairState = view.compare ? 'waiting' : 'single';
    commit();
  });
  button('two', '读取样本2', () => {
    view.sample = 2;
    pairState = view.compare ? 'waiting' : 'single';
    commit();
  });
  button('change', '调整放大倍率', () => {
    view.magnification = view.magnification === 1 ? 2 : 1;
    pairState = view.compare ? 'waiting' : 'single';
    commit();
  });
  button('pair', '对照两幅图', () => {
    view.compare = true;
    pairState = 'waiting';
    commit();
  });
  button('cancel', '结束对照', () => {
    view.compare = false;
    pairState = 'cancelled';
    commit();
  });

  // 窗口拖动会连续触发 resize: 按帧合并, 且只在跨越 390/600 宽度断点时重新取对应尺寸。
  let resizeQueued = false;
  window.addEventListener('resize', () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      const kind = window.innerWidth < 600 ? 'small' : 'wide';
      if (kind === widthKind) return;
      widthKind = kind;
      pairState = view.compare ? 'waiting' : 'single';
      commit();
    });
  });

  commit();
}
