// 当前截面的访问器，供签认核对资料面板回查对应条目
const recordAccessors = [];
export function registerCurrentRecord(getter) { recordAccessors.push(getter); }
export function currentRecord() { return recordAccessors.length ? recordAccessors[0]() : ''; }
