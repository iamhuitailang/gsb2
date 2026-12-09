export function fixture({ config, stage, button, report, metric }) {
  // 预置的 .scroller 样式此前未被使用;接入它,放大后的图才可在固定视口内滚动检看。
  const scroller = document.createElement('div');
  scroller.className = 'scroller';
  const figure = document.createElement('figure');
  scroller.append(figure);
  stage.append(scroller);

  const image = new Image();
  image.alt = config.unit + '图像';
  const second = new Image();
  second.alt = '逆光 ' + config.unit;
  const caption = document.createElement('figcaption');
  figure.append(image, caption);

  let paired = false, cancelled = false, sample = 0, requestId = 0, magnification = 1;
  let bucket = window.innerWidth < 600 ? 'small' : 'wide';
  // 仅记录“当前样块”已预取的 URL;不预取其他样块,也不预取另一宽度。
  const readyUrls = new Set();

  function source(width, id, side, zoom) {
    return '/sample-' + width + '.png?sample=' + id + '&side=' + side + '&zoom=' + zoom;
  }

  function prefetch(url) {
    if (readyUrls.has(url)) return;
    const img = new Image();
    img.src = url;
    img.decode().then(() => readyUrls.add(url)).catch(() => {});
  }

  // 以图像内容中心为锚点,换图(并改宽度)后把同一内容点还原到视口中心。
  // 用图片自身几何计算内容中心,不能用视口中心反推:容器不可滚时 scrollLeft 恒为 0 会丢锚点。
  // 还原必须等新宽度完成布局:同步帧内容器的可滚动范围还是旧值,赋值会被钳住。
  function preserveCenter(mutate) {
    const centerX = scroller.scrollLeft + figure.offsetLeft + image.offsetLeft + image.offsetWidth / 2;
    const centerY = scroller.scrollTop + figure.offsetTop + image.offsetTop + image.offsetHeight / 2;
    mutate();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      scroller.scrollLeft = centerX - figure.offsetLeft - image.offsetLeft - image.offsetWidth / 2;
      scroller.scrollTop = centerY - figure.offsetTop - image.offsetTop - image.offsetHeight / 2;
    }));
  }

  function load() {
    cancelled = false;
    const id = sample;
    const serial = ++requestId;
    const zoom = magnification; // 快照:回调里绝不用共享的 magnification
    const width = window.innerWidth < 600 ? 'small' : 'wide';
    bucket = width;
    // 新一轮取图后,上一轮的后台预取作废:慢回来的旧响应不会再被采用。
    readyUrls.clear();

    // 冷开/切换样块时这里只有一张主图;不再拉另一宽度的备用图或其他样块的图。
    const primaryUrl = source(width, id, 'front', zoom);
    const primary = new Image();
    primary.src = primaryUrl;
    const backUrl = source(width, id, 'back', zoom);
    const back = paired ? new Image() : null;
    if (back) back.src = backUrl;

    report('读取 ' + config.unit + ' ' + id, { selected: id, state: 'loading', version: serial });

    primary.decode().then(() => {
      if (serial !== requestId) return; // 过期响应(旧倍率/旧样块)一律丢弃
      readyUrls.add(primaryUrl);
      metric('apply-image', () => {
        preserveCenter(() => {
          // 预取过的 URL 命中内存缓存,同一元素换 src 不产生网络请求且布局连续。
          image.src = primaryUrl;
          image.style.width = (zoom * 88) + '%';
          caption.textContent = config.unit + ' ' + id + ' · ' + primary.naturalWidth + 'px';
        });
      });
      report('画面 ' + id + ' 已到达', { shown: id, selected: sample, width: primary.naturalWidth,
        state: 'ready', imageVersion: serial, paired, cancelled });
      // 首轮流量到此为止;主图到达后再后台预取同一编号的另一倍率,供 400ms 内切换。
      const otherZoom = zoom === 1 ? 2 : 1;
      prefetch(source(width, id, 'front', otherZoom));
      if (paired) prefetch(source(width, id, 'back', otherZoom));
    }).catch(() => {
      if (serial === requestId) report('图像读取失败', { state: 'error' });
    });

    if (back) back.decode().then(() => {
      if (serial !== requestId) return;
      readyUrls.add(backUrl);
      second.src = backUrl;
      if (!second.isConnected) figure.insertBefore(second, caption);
      report('两幅图已载入', { reverse: id, paired, cancelled });
    }).catch(() => {});
  }

  button('one', '读取样本1', () => { sample = 1; load(); });
  button('two', '读取样本2', () => { sample = 2; load(); });
  button('change', '调整放大倍率', () => { magnification = magnification === 1 ? 2 : 1; load(); });
  button('pair', '对照两幅图', () => { paired = true; load(); });
  button('cancel', '结束对照', () => {
    paired = false;
    cancelled = true;
    second.remove();
    load();
  });

  // 仅在跨越 small/wide 断点时重新取对应宽度的图,同宽度的 resize 不产生流量。
  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      const next = window.innerWidth < 600 ? 'small' : 'wide';
      if (next !== bucket) load();
    });
  });

  load();
}
