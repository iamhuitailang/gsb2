export function fixture({ config, stage, button, report, metric }) {
  const figure = document.createElement('figure');
  const image = new Image();
  image.alt = config.unit + '图像';
  // 逆光图保持单例，避免反复插入产生重复元素
  const second = new Image();
  second.alt = '逆光 ' + config.unit;
  second.hidden = true;
  const caption = document.createElement('figcaption');
  figure.append(image, second, caption);
  stage.append(figure);

  let paired = false, cancelled = false, sample = 0, version = 0, magnification = 1;
  let lastKey = '';
  // 已解码图像缓存：转屏/重选同一样本时直接命中，不再发起请求
  const decoded = new Map();
  const inflight = new Map();

  function source(width, id, side) {
    return '/sample-' + width + '.png?sample=' + id + '&side=' + side + '&zoom=' + magnification;
  }

  // 仅按当前视口宽度取对应分辨率，绝不预取另一尺寸
  function currentWidth() {
    return window.innerWidth < 600 ? 'small' : 'wide';
  }

  // 命中缓存则复用已解码图像，否则只请求当前所需的一张
  function fetchImage(url) {
    const cached = decoded.get(url);
    if (cached) return Promise.resolve(cached);
    if (inflight.has(url)) return inflight.get(url);
    const pending = new Image();
    pending.src = url;
    const promise = pending.decode().then(() => {
      decoded.set(url, pending);
      inflight.delete(url);
      return pending;
    }).catch(error => {
      inflight.delete(url);
      throw error;
    });
    inflight.set(url, promise);
    return promise;
  }

  function load() {
    cancelled = false;
    const id = sample;
    const width = currentWidth();
    const key = [width, id, magnification, paired].join('|');
    if (key === lastKey) return; // 视口/选择未变化时不重复请求，也不占用版本号
    lastKey = key;
    const serial = ++version;

    const frontUrl = source(width, id, 'front');
    const backUrl = paired ? source(width, id, 'back') : null;
    report('读取 ' + config.unit + ' ' + id, { selected: id, state: 'loading', version: serial });

    fetchImage(frontUrl).then(primary => {
      if (serial !== version) return; // 旧响应一律丢弃，画面只认最后一次选择
      metric('apply-image', () => {
        image.src = primary.src;
        image.style.width = (magnification * 88) + '%';
        caption.textContent = config.unit + ' ' + id + ' · ' + primary.naturalWidth + 'px';
      });
      report('画面 ' + id + ' 已到达', { shown: id, selected: sample, width: primary.naturalWidth,
        state: 'ready', imageVersion: serial, paired, cancelled });
    }).catch(() => {
      if (serial === version) report('图像读取失败', { state: 'error' });
    });

    if (backUrl) {
      second.hidden = false;
      fetchImage(backUrl).then(back => {
        if (serial !== version) return;
        second.src = back.src;
        report('两幅图已载入', { reverse: id, paired, cancelled });
      }).catch(() => {});
    } else {
      second.hidden = true;
      second.removeAttribute('src');
    }
  }

  button('one', '读取样本1', () => { sample = 1; load(); });
  button('two', '读取样本2', () => { sample = 2; load(); });
  button('change', '调整放大倍率', () => { magnification = magnification === 1 ? 2 : 1; load(); });
  button('pair', '对照两幅图', () => { paired = true; load(); });
  button('cancel', '结束对照', () => { paired = false; cancelled = true; second.hidden = true; second.removeAttribute('src'); load(); });

  // 转屏/拖拽窗口会连续触发 resize，合并为一次加载，避免中途用错纹样
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(load, 150);
  });
  load();
}
