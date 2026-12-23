(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LumiQrMini = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // Minimal ISO/IEC 18004 QR Code encoder (Byte mode, EC Level L, Versions 1-10, Mask 0)
  // Covers up to 271 UTF-8 bytes (Bilibili login QR URLs are ~80-110 bytes -> Version 5-6).
  const VER_INFO = [
    null,
    { total: 26, ec: 7, blocks: [[1, 19]], align: [] },
    { total: 44, ec: 10, blocks: [[1, 34]], align: [6, 18] },
    { total: 70, ec: 15, blocks: [[1, 55]], align: [6, 22] },
    { total: 100, ec: 20, blocks: [[1, 80]], align: [6, 26] },
    { total: 134, ec: 26, blocks: [[1, 108]], align: [6, 30] },
    { total: 172, ec: 18, blocks: [[2, 68]], align: [6, 34] },
    { total: 196, ec: 20, blocks: [[2, 78]], align: [6, 22, 38] },
    { total: 242, ec: 24, blocks: [[2, 97]], align: [6, 24, 42] },
    { total: 292, ec: 30, blocks: [[2, 116]], align: [6, 26, 46] },
    { total: 346, ec: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] }
  ];

  // Precomputed 15-bit BCH format info for EC Level L (01) + Mask 0 (000) -> 0x77c4
  const FORMAT_BITS_L_MASK0 = 0x77c4;
  // Version info (18-bit Golay) for versions 7..10
  const VERSION_BITS = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGalois() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const res = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      res.copyWithin(0, 1);
      res[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j++) {
          res[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return res;
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    return Uint8Array.from(Buffer.from(String(str || ''), 'utf8'));
  }

  function encodeMatrix(text) {
    const bytes = encodeUtf8(String(text || ''));
    let ver = 0;
    for (let v = 1; v <= 10; v++) {
      const dataCap = VER_INFO[v].blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
      const overheadBits = 4 + (v <= 9 ? 8 : 16);
      if (overheadBits + bytes.length * 8 <= dataCap * 8) {
        ver = v;
        break;
      }
    }
    if (!ver) throw new Error('QR payload too long');

    const info = VER_INFO[ver];
    const dataCap = info.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, ver <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);
    // Terminator + pad to byte boundary
    const maxBits = dataCap * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
      codewords.push(byte);
    }
    let padToggle = 0;
    while (codewords.length < dataCap) {
      codewords.push(padToggle++ % 2 === 0 ? 0xec : 0x11);
    }

    // Split into blocks & compute RS EC
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [cnt, dc] of info.blocks) {
      for (let k = 0; k < cnt; k++) {
        const slice = codewords.slice(offset, offset + dc);
        offset += dc;
        dataBlocks.push(slice);
        ecBlocks.push(rsRemainder(slice, info.ec));
      }
    }

    // Interleave data & EC codewords
    const finalBytes = [];
    const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const blk of dataBlocks) if (i < blk.length) finalBytes.push(blk[i]);
    }
    for (let i = 0; i < info.ec; i++) {
      for (const blk of ecBlocks) finalBytes.push(blk[i]);
    }

    const size = ver * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    };

    // Finder patterns + separators
    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          const dark = dist !== 2 && dist !== 4;
          setFunc(r, c, dark);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const pos = info.align;
    for (const r of pos) {
      for (const c of pos) {
        if (isFunc[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }

    // Format info + dark module
    const drawFormat = fmt => {
      for (let i = 0; i <= 5; i++) setFunc(8, i, (fmt >>> (14 - i)) & 1);
      setFunc(8, 7, (fmt >>> 8) & 1);
      setFunc(8, 8, (fmt >>> 7) & 1);
      setFunc(7, 8, (fmt >>> 6) & 1);
      for (let i = 9; i < 15; i++) setFunc(14 - i, 8, (fmt >>> (14 - i)) & 1);

      for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, (fmt >>> i) & 1);
      for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, (fmt >>> i) & 1);
      setFunc(size - 8, 8, 1);
    };
    drawFormat(FORMAT_BITS_L_MASK0);

    if (ver >= 7 && VERSION_BITS[ver]) {
      const vb = VERSION_BITS[ver];
      for (let i = 0; i < 18; i++) {
        const bit = (vb >>> i) & 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // Place data bits (zigzag) + apply Mask 0 ((r + c) % 2 === 0)
    let bitIdx = 0;
    const totalBits = finalBytes.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (isFunc[r][c]) continue;
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (finalBytes[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          if ((r + c) % 2 === 0) bit ^= 1;
          modules[r][c] = bit;
        }
      }
    }

    return { size, version: ver, modules };
  }

  function renderToCanvas(canvas, text, { sizePx = 200, margin = 4 } = {}) {
    if (!canvas) return null;
    const qr = encodeMatrix(text);
    const total = qr.size + margin * 2;
    const scale = Math.max(2, Math.floor(sizePx / total));
    const dim = total * scale;
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    if (!ctx) return qr;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#111827';
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
        }
      }
    }
    return qr;
  }

  return { encodeMatrix, renderToCanvas };
});
