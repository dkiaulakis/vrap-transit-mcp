/**
 * Pure deterministic ISO/IEC 18004 QR Code SVG generator (Versions 1–6, ECC-L, Byte mode).
 * Zero external dependencies or network calls.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsEncode(data, ecCount) {
  let gen = [1];
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Array(gen.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < gen.length; j += 1) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], factor);
    }
    gen = next;
  }
  const rem = new Uint8Array(data.length + ecCount);
  rem.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = rem[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        rem[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return rem.slice(data.length);
}

// [version, dataCodewords, ecCodewordsPerBlock, alignmentCenters]
const VERSION_SPECS = [
  [1, 19, 7, []],
  [2, 34, 10, [6, 18]],
  [3, 55, 15, [6, 22]],
  [4, 80, 20, [6, 26]],
  [5, 108, 26, [6, 30]],
  [6, 136, 18, [6, 34]] // 2 blocks of (68 data, 18 ec) -> handled below
];

function encodeCodewords(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8');
  const spec = VERSION_SPECS.find(([, dataCw]) => bytes.length + 2 <= dataCw) || VERSION_SPECS[VERSION_SPECS.length - 1];
  const [version, dataCw, ecPerBlock, align] = spec;
  const maxBytes = dataCw - 2;
  const payload = bytes.subarray(0, maxBytes);

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(dataCw);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i * 8 + b];
    data[i] = byte;
  }
  for (let i = bits.length / 8, p = 0; i < dataCw; i += 1, p += 1) {
    data[i] = p % 2 === 0 ? 0xec : 0x11;
  }

  if (version === 6) {
    const b1 = data.subarray(0, 68);
    const b2 = data.subarray(68, 136);
    const e1 = rsEncode(b1, ecPerBlock);
    const e2 = rsEncode(b2, ecPerBlock);
    const codewords = [];
    for (let i = 0; i < 68; i += 1) codewords.push(b1[i], b2[i]);
    for (let i = 0; i < ecPerBlock; i += 1) codewords.push(e1[i], e2[i]);
    return { version, align, codewords };
  }

  const ec = rsEncode(data, ecPerBlock);
  return { version, align, codewords: [...data, ...ec] };
}

function buildQrMatrix(text) {
  const { version, align, codewords } = encodeCodewords(text);
  const size = 17 + version * 4;
  const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFixed = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = val ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  const placeFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onEdge = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFixed(r0 + dr, c0 + dc, inBox && (onEdge || inCore));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFixed(6, i, i % 2 === 0);
    setFixed(i, 6, i % 2 === 0);
  }
  setFixed(4 * version + 9, 8, 1);

  for (const r of align) {
    for (const c of align) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFixed(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  const bitStream = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b -= 1) bitStream.push((cw >> b) & 1);
  }

  let idx = 0;
  let dir = -1;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = dir === -1 ? size - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!reserved[r][c]) {
          const bit = idx < bitStream.length ? bitStream[idx++] : 0;
          const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit; // Mask 0
          mat[r][c] = masked;
        }
      }
    }
    dir = -dir;
  }

  // Format bits for ECC-L (01) + Mask 0 (000) -> 0b01000 -> BCH+XOR = 0x77C4 (MSB first)
  const fmt = 0x77c4;
  const fCoords1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const fCoords2 = [[size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8], [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1]];
  for (let i = 0; i < 15; i += 1) {
    const bit = (fmt >> (14 - i)) & 1;
    mat[fCoords1[i][0]][fCoords1[i][1]] = bit;
    mat[fCoords2[i][0]][fCoords2[i][1]] = bit;
  }

  return mat;
}

function escapeXmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Render a crisp, deterministic SVG QR code with a 4-module quiet zone. */
export function generateQrSvg(urlText, opts = {}) {
  const mat = buildQrMatrix(urlText);
  const size = mat.length;
  const quiet = 4;
  const total = size + quiet * 2;
  const label = escapeXmlAttr(opts.label || `QR code for ${urlText}`);
  const px = Number.isFinite(opts.size) ? opts.size : 220;

  let path = '';
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (mat[r][c] === 1) {
        path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#111827"/></svg>`;
}
