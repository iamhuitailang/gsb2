import codes from './handover.json';

export function downloadFile(summary) {
  const { version, name } = summary;
  const rows = [['批次', '服务', '检查项', '工单', '责任组']];
  for (const code of codes) rows.push([version, name, code.id, code.ticket, code.owner]);
  const csv = rows.map(row => row.map(cell => '"' + cell.replaceAll('"', '""') + '"').join(',')).join('\r\n');
  const objectUrl = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = version + '-handover.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
