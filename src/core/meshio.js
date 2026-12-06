// 本地三角网格读写：STL（二进制/ASCII）与 OBJ
// 统一返回 { positions: number[], indices: number[], name }

function parseASCIISTL(text) {
  const positions = [];
  const indices = [];
  const verts = [];
  const re = /vertex\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    verts.push(Number(m[1]), Number(m[2]), Number(m[3]));
    if (verts.length / 3 === 3) {
      const base = positions.length / 3;
      for (let i = 0; i < 9; i++) positions.push(verts[i]);
      indices.push(base, base + 1, base + 2);
      verts.length = 0;
    }
  }
  return { positions, indices };
}

function parseBinarySTL(buffer) {
  const dv = new DataView(buffer);
  const triCount = dv.getUint32(80, true);
  const positions = [];
  const indices = [];
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    off += 12; // 法向（忽略，渲染时可重算）
    const base = positions.length / 3;
    for (let k = 0; k < 3; k++) {
      positions.push(
        dv.getFloat32(off, true),
        dv.getFloat32(off + 4, true),
        dv.getFloat32(off + 8, true)
      );
      off += 12;
    }
    indices.push(base, base + 1, base + 2);
    off += 2; // 属性字节
  }
  return { positions, indices };
}

function looksLikeBinarySTL(buffer) {
  if (buffer.byteLength < 84) return false;
  const head = new Uint8Array(buffer, 0, 5);
  const ascii = new TextDecoder().decode(head).toLowerCase() === 'solid';
  if (!ascii) return true;
  // 以 solid 开头仍可能是二进制；用三角形数与文件长度校验
  const triCount = new DataView(buffer).getUint32(80, true);
  return 84 + triCount * 50 === buffer.byteLength;
}

export function parseSTL(buffer) {
  if (looksLikeBinarySTL(buffer)) return parseBinarySTL(buffer);
  return parseASCIISTL(new TextDecoder().decode(buffer));
}

export function parseOBJ(text) {
  const positions = [];
  const indices = [];
  const v = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === 'v') {
      v.push(Number(parts[1]), Number(parts[2]), Number(parts[3]));
    } else if (parts[0] === 'f') {
      const fan = parts
        .slice(1)
        .map((tok) => parseInt(tok.split('/')[0], 10) - 1);
      for (let i = 1; i < fan.length - 1; i++) {
        for (const vi of [fan[0], fan[i], fan[i + 1]]) {
          indices.push(positions.length / 3);
          positions.push(v[vi * 3], v[vi * 3 + 1], v[vi * 3 + 2]);
        }
      }
    }
  }
  return { positions, indices };
}

export function loadMeshFile(file) {
  const name = file.name;
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  return file.arrayBuffer().then((buffer) => {
    let mesh;
    if (ext === '.stl') {
      mesh = parseSTL(buffer);
    } else if (ext === '.obj') {
      mesh = parseOBJ(new TextDecoder().decode(buffer));
    } else {
      throw new Error('不支持的文件格式：' + ext + '（支持 .stl / .obj）');
    }
    if (mesh.indices.length === 0) throw new Error('文件中没有读到三角形');
    return { ...mesh, name };
  });
}

// 导出二进制 STL（单位由调用方先对坐标做换算，保证导出值=显示值）
export function writeBinarySTL(mesh) {
  const triCount = mesh.indices.length / 3;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  u8.fill(0, 0, 80);
  dv.setUint32(80, triCount, true);
  let off = 84;
  const p = mesh.positions;
  for (let t = 0; t < triCount; t++) {
    off += 12; // 法向留零
    for (let k = 0; k < 3; k++) {
      const vi = mesh.indices[t * 3 + k] * 3;
      dv.setFloat32(off, p[vi], true);
      dv.setFloat32(off + 4, p[vi + 1], true);
      dv.setFloat32(off + 8, p[vi + 2], true);
      off += 12;
    }
    dv.setUint16(off, 0, true);
    off += 2;
  }
  return new Blob([buffer], { type: 'application/octet-stream' });
}
