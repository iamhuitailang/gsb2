import register from './portable-register.json';

export function download(active) {
  const escape = value => '"' + value.replaceAll('"', '""') + '"';
  const lines = [["车队",'批次',"病例交接编号",'交接编号','状态']];
  for (const row of register[active.area]) lines.push([active.name, active.id, ...row]);
  const blob = new Blob(['\ufeff', lines.map(row => row.map(escape).join(',')).join('\r\n')], {type:'text/csv;charset=utf-8'});
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = active.id + '.csv';
  link.href = href;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
