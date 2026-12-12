export const totalLength = 1_573_133;
const itemLengths = [
  { id: '001', start: 4096, length: 19_456 },
  { id: '002', start: 17408, length: 20_480 },
  { id: '003', start: 70_144, length: 16_384 },
  { id: '096', start: totalLength - 5037, length: 5037 },
];

export function describe(revision) {
  return {
    revision,
    totalLength,
    download: `/archive/${revision}.pack`,
    entries: itemLengths.map(({ id, start, length }) => ({
      id,
      start: revision === 'R2' && id !== '096' ? start + 2048 : start,
      length,
    })),
  };
}

export function archive(revision) {
  const bytes = Buffer.alloc(totalLength, ' ');
  const width = 128;
  for (let offset = 0, row = 1; offset < bytes.length; offset += width, row++) {
    const prefix = `${revision} row ${String(row).padStart(6, '0')} station ${row % 19} reading ${(row * 103) % 997}`;
    bytes.write(prefix, offset);
    if (offset + width <= bytes.length) {
      bytes.write('档案交接', offset + 64);
      bytes[offset + width - 1] = 10;
    }
  }
  return bytes;
}
