// scripts/qr.mjs
//
// A small QR code encoder (byte mode, error-correction level L, versions 1-40), written out here
// because nothing in scripts/ may need `npm install`. Used by valorant-phone-link.mjs, whose code
// carries a live Riot session, which is also why it isn't handed to an online QR generator.
//
//   qrMatrix(text) -> array of rows of booleans (true = dark), without the quiet zone
//
// Follows ISO/IEC 18004. Level L because the code is read once, off a screen, and a session cookie
// is long: more correction would only make the squares smaller.

const EC_PER_BLOCK = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
const BLOCKS = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];

// GF(256) multiplication, polynomial 0x11D
function mul(a, b){
  let out = 0;
  for (let i = 7; i >= 0; i--) {
    out = (out << 1) ^ ((out >>> 7) * 0x11D);
    if ((b >>> i) & 1) out ^= a;
  }
  return out;
}

function errorCorrection(data, degree){
  const divisor = new Array(degree).fill(0);
  divisor[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      divisor[j] = mul(divisor[j], root) ^ (divisor[j + 1] || 0);
    }
    root = mul(root, 2);
  }
  const rem = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift();
    rem.push(0);
    divisor.forEach((d, i) => { rem[i] ^= mul(d, factor); });
  }
  return rem;
}

// how many data + correction bits a version has room for, once the fixed patterns are drawn
function rawBits(v){
  let n = (16 * v + 128) * v + 64;
  if (v >= 2) {
    const align = Math.floor(v / 7) + 2;
    n -= (25 * align - 10) * align - 55;
    if (v >= 7) n -= 36;
  }
  return n;
}
const totalBytes = v => Math.floor(rawBits(v) / 8);
const dataBytes = v => totalBytes(v) - EC_PER_BLOCK[v] * BLOCKS[v];

function alignmentPositions(v){
  if (v === 1) return [];
  const count = Math.floor(v / 7) + 2;
  const step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (count * 2 - 2)) * 2;
  const out = [6];
  for (let pos = v * 4 + 10; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

// The standard's four readability penalties; the mask with the lowest total is used.
function penalty(m){
  const size = m.length;
  let score = 0, dark = 0;
  const lines = [...m, ...m.map((_, i) => m.map(row => row[i]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) { run++; continue; }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    const s = line.map(b => (b ? '1' : '0')).join('');
    for (let i = 0; i + 11 <= size; i++) {
      const part = s.slice(i, i + 11);
      if (part === '10111010000' || part === '00001011101') score += 40;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (m[y][x]) dark++;
      if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

export function qrMatrix(text){
  const bytes = [...new TextEncoder().encode(text)];
  let v = 1;
  while (v <= 40 && 4 + (v < 10 ? 8 : 16) + bytes.length * 8 > dataBytes(v) * 8) v++;
  if (v > 40) throw new Error('Too much text for one QR code.');

  // mode, length, data, terminator, padding
  const bits = [];
  const push = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  push(4, 4);
  push(bytes.length, v < 10 ? 8 : 16);
  bytes.forEach(b => push(b, 8));
  const room = dataBytes(v) * 8;
  push(0, Math.min(4, room - bits.length));
  push(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < room; pad ^= 0xEC ^ 0x11) push(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // split into blocks, add correction to each, interleave
  const short = Math.floor(totalBytes(v) / BLOCKS[v]) - EC_PER_BLOCK[v];
  const shortCount = BLOCKS[v] - totalBytes(v) % BLOCKS[v];
  const blocks = [];
  for (let i = 0, at = 0; i < BLOCKS[v]; i++) {
    const part = data.slice(at, at += short + (i < shortCount ? 0 : 1));
    blocks.push({ part, ec: errorCorrection(part, EC_PER_BLOCK[v]) });
  }
  const stream = [];
  for (let i = 0; i <= short; i++) blocks.forEach(b => { if (i < b.part.length) stream.push(b.part[i]); });
  for (let i = 0; i < EC_PER_BLOCK[v]; i++) blocks.forEach(b => stream.push(b.ec[i]));

  // fixed patterns; `fixed` marks the squares data may not use
  const size = v * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, on) => { m[y][x] = !!on; fixed[y][x] = true; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy));
      if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4);
    }
  }
  const align = alignmentPositions(v), last = align.length - 1;
  align.forEach((cx, i) => align.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return; // finder corners
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }));
  const drawFormat = mask => {
    const info = (1 << 3) | mask; // 01 = level L
    let rem = info;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((info << 10) | rem) ^ 0x5412;
    const bit = i => (f >>> i) & 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0); // reserves the squares; redrawn once the mask is known
  if (v >= 7) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    const info = (v << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + i % 3, b = Math.floor(i / 3);
      set(a, b, (info >>> i) & 1);
      set(b, a, (info >>> i) & 1);
    }
  }

  // data, in two-wide columns zig-zagging up and down from the bottom right
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
        if (!fixed[y][x] && n < stream.length * 8) { m[y][x] = !!((stream[n >>> 3] >>> (7 - (n & 7))) & 1); n++; }
      }
    }
  }

  const flip = mask => m.forEach((row, y) => row.forEach((_, x) => { if (!fixed[y][x] && MASKS[mask](x, y)) row[x] = !row[x]; }));
  let best = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask); drawFormat(mask);
    const score = penalty(m);
    if (score < bestScore) { best = mask; bestScore = score; }
    flip(mask); // masking twice undoes it
  }
  flip(best); drawFormat(best);
  return m;
}

export function qrSvg(text){
  const m = qrMatrix(text);
  const size = m.length + 8; // four light squares all round, which scanners need
  let path = '';
  m.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x + 4} ${y + 4}h1v1h-1z`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${path}"/></svg>`;
}
