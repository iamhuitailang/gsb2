export function fixture({ config, stage, button, report, metric }) {
  const figure = document.createElement('figure');
  const image = new Image();
  image.alt = config.unit + '图像';
  const second = new Image();
  second.alt = '逆光 ' + config.unit;
  const caption = document.createElement('figcaption');
  figure.append(image, caption);
  stage.append(figure);
  let paired = false, cancelled = false, sample = 0, version = 0, magnification = 1;
  function source(width, id, side) {
    return '/sample-' + width + '.png?sample=' + id + '&side=' + side + '&zoom=' + magnification;
  }
  function load() {
    cancelled = false;
    const id = sample;
    const serial = ++version;
    const width = window.innerWidth < 600 ? 'small' : 'wide';
    const primary = new Image();
    primary.src = source(width, id, 'front');
    const spare = new Image();
    spare.src = source(width === 'small' ? 'wide' : 'small', id, 'front');
    const back = paired ? new Image() : null;
    if (back) back.src = source(width, id, 'back');
    report('读取 ' + config.unit + ' ' + id, { selected: id, state: 'loading', version: serial });
    primary.decode().then(() => {
      metric('apply-image', () => {
        image.src = primary.src;
        image.style.width = (magnification * 88) + '%';
        caption.textContent = config.unit + ' ' + id + ' · ' + primary.naturalWidth + 'px';
      });
      report('画面 ' + id + ' 已到达', { shown: id, selected: sample, width: primary.naturalWidth,
        state: 'ready', imageVersion: serial, paired, cancelled });
    }).catch(() => report('图像读取失败', { state: 'error' }));
    if (back) back.decode().then(() => {
      second.src = back.src;
      figure.insertBefore(second, caption);
      report('两幅图已载入', { reverse: id, paired, cancelled });
    }).catch(() => {});
  }
  button('one', '读取样本1', () => { sample = 1; load(); });
  button('two', '读取样本2', () => { sample = 2; load(); });
  button('change', '调整放大倍率', () => { magnification = magnification === 1 ? 2 : 1; load(); });
  button('pair', '对照两幅图', () => { paired = true; load(); });
  button('cancel', '结束对照', () => { paired = false; cancelled = true; second.remove(); });
  window.addEventListener('resize', load);
  load();
}
