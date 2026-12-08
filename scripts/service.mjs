const names = { gateway: '支付网关', billing: '发票服务', ledger: '账本服务' };
const versions = { gateway: 'g-142', billing: 'b-84', ledger: 'l-315' };

export const routes = {
  '/api/notice': () => ({ delay: 320, data: { message: '本周变更窗口为周三 21:00—23:00，请保留当前批次的复盘记录。' } }),
  '/api/release': url => {
    const key = url.searchParams.get('service');
    return { delay: key === 'gateway' ? 210 : 100, data: { name: names[key], version: versions[key] } };
  },
  '/api/stages': url => {
    const key = url.searchParams.get('service');
    return { delay: key === 'gateway' ? 260 : 125, data: { stages: [
      { time: '21:00', id: key + '-104', label: '制品入库' },
      { time: '21:08', id: key + '-826', label: '灰度核验' },
      { time: '21:18', id: key + '-1811', label: '切换确认' },
    ] } };
  },
};
