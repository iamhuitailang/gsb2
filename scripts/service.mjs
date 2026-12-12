import { searchInArea } from '../src/lookup-core.js';
const records = {"central":{"id":"K891-1","area":"central","name":"预算卷","status":"待核验"},"north":{"id":"K891-2","area":"north","name":"规划卷","status":"校验中"},"south":{"id":"K891-3","area":"south","name":"申诉卷","status":"已复核"}};
const details = {"central":[{"id":"K891-1-00","label":"入库记账","time":"09:05","state":"已确认","reference":"997480544D"},{"id":"K891-1-01","label":"位置复核","time":"09:12","state":"待复核","reference":"30AB0A8B3B"},{"id":"K891-1-02","label":"交接复查","time":"09:19","state":"核查结束","reference":"06ABF4BB08"}],"north":[{"id":"K891-2-00","label":"入库记账","time":"09:05","state":"已确认","reference":"55E9C877D5"},{"id":"K891-2-01","label":"位置复核","time":"09:12","state":"待复核","reference":"3BC379998F"},{"id":"K891-2-02","label":"交接复查","time":"09:19","state":"核查结束","reference":"C2130708A9"}],"south":[{"id":"K891-3-00","label":"入库记账","time":"09:05","state":"已确认","reference":"BF974F702F"},{"id":"K891-3-01","label":"位置复核","time":"09:12","state":"待复核","reference":"B39A53C104"},{"id":"K891-3-02","label":"交接复查","time":"09:19","state":"核查结束","reference":"50C391D663"}]};
const failed = new Set();
const group = url => Object.hasOwn(records, url.searchParams.get('area')) ? url.searchParams.get('area') : 'central';
const areaName = area => records[area].name;
export const routes = {
  '/api/records': url => {
    const area = group(url);
    return {delay: area === 'central' ? 140 : area === 'north' ? 85 : 105, data: records[area]};
  },
  '/api/entries': url => {
    const area = group(url);
    const trial = url.searchParams.get('trial');
    const key = trial + ':' + area;
    if (false && trial && !failed.has(key)) {
      failed.add(key);
      return {status: 503, delay: 65, data: {error:'暂时无法读取'}};
    }
    return {delay: area === 'central' ? 260 : area === 'north' ? 100 : 140, data: {rows:details[area]}};
  },
  '/api/board-message': () => ({delay: 410, data:{message: "今日卷宗会涉及交接班，请在本班结束前完成记录核验。"}}),
  '/api/heart': url => ({delay: 340, data:{area:group(url),label:'服务状态正常'}}),
  '/api/search': async url => {
    const q = url.searchParams.get('q') ?? '';
    const area = group(url);
    // 与浏览器内 lookupMatches 共用同一份档案与前缀索引：保留全部匹配、原始顺序与原编号。
    const rows = (await searchInArea(q, area)).map(row => ({
      ref: row.key,
      source: areaName(area),
      note: row.label,
      state: row.state,
    }));
    return {delay: q.trim().length < 3 ? 295 : 78, data:{q: q.normalize('NFKC').toUpperCase(), rows}};
  },
};
