import register from './portable-register.json';

export function describeHit(area, row) {
  const parts = row.ref.split('-');
  const code = [...parts.slice(0, -1), parts.at(-1).padStart(4, '0')].join('-');
  const entry = register[area].find(item => item[0] === code);
  return entry ? row.note + ' · ' + entry[1] : row.note;
}
