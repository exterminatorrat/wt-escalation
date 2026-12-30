const ECC_CODEWORDS_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const NUM_ERROR_CORRECTION_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGNMENT_PATTERN_POSITIONS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMultiply(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rawDataModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const alignments = Math.floor(version / 7) + 2;
    result -= (25 * alignments - 10) * alignments - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function dataCodewords(version) {
  return Math.floor(rawDataModules(version) / 8) - ECC_CODEWORDS_PER_BLOCK[version] * NUM_ERROR_CORRECTION_BLOCKS[version];
}

function appendBits(target, value, length) {
  for (let i = length - 1; i >= 0; i--) target.push((value >>> i) & 1);
}

function buildDataCodewords(bytes, version) {
  const capacityBits = dataCodewords(version) * 8;
  const bits = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) appendBits(bits, byte, 8);
  const terminator = Math.min(4, capacityBits - bits.length);
  appendBits(bits, 0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    out.push(byte);
  }
  let pad = 0xec;
  while (out.length < dataCodewords(version)) {
    out.push(pad);
    pad = pad === 0xec ? 0x11 : 0xec;
  }
  return out;
}

function reedSolomonDivisor(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data, divisor) {
  const result = new Array(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift();
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] ^= gfMultiply(divisor[i], factor);
    }
  }
  return result;
}

function interleaveCodewords(data, version) {
  const blockCount = NUM_ERROR_CORRECTION_BLOCKS[version];
  const eccLength = ECC_CODEWORDS_PER_BLOCK[version];
  const rawCodewords = Math.floor(rawDataModules(version) / 8);
  const shortBlocks = blockCount - (rawCodewords % blockCount);
  const shortBlockLength = Math.floor(rawCodewords / blockCount);
  const divisor = reedSolomonDivisor(eccLength);
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < blockCount; i++) {
    const length = shortBlockLength - eccLength + (i < shortBlocks ? 0 : 1);
    const blockData = data.slice(offset, offset + length);
    offset += length;
    blocks.push({ data: blockData, ecc: reedSolomonRemainder(blockData, divisor) });
  }
  const result = [];
  const longest = Math.max(...blocks.map(block => block.data.length));
  for (let i = 0; i < longest; i++) {
    for (const block of blocks) {
      if (i < block.data.length) result.push(block.data[i]);
    }
  }
  for (let i = 0; i < eccLength; i++) {
    for (const block of blocks) result.push(block.ecc[i]);
  }
  return result;
}

function chooseVersion(byteLength) {
  for (let version = 1; version <= 6; version++) {
    const bitsNeeded = 4 + (version <= 9 ? 8 : 16) + byteLength * 8;
    if (bitsNeeded <= dataCodewords(version) * 8) return version;
  }
  throw new Error('Pairing URL is too long for the built-in QR encoder');
}

function createMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Uint8Array(size)),
    functional: Array.from({ length: size }, () => new Uint8Array(size)),
  };
}

function setFunction(matrix, x, y, dark) {
  matrix.modules[y][x] = dark ? 1 : 0;
  matrix.functional[y][x] = 1;
}

function drawFinder(matrix, centerX, centerY) {
  const { size, modules, functional } = matrix;
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      if (x < 0 || x >= size || y < 0 || y >= size) continue;
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      modules[y][x] = distance !== 2 && distance !== 4 ? 1 : 0;
      functional[y][x] = 1;
    }
  }
}

function drawAlignment(matrix, centerX, centerY) {
  const { modules, functional } = matrix;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      modules[y][x] = Math.max(Math.abs(dx), Math.abs(dy)) !== 1 ? 1 : 0;
      functional[y][x] = 1;
    }
  }
}

function drawFormatBits(matrix, mask) {
  const { size } = matrix;
  const data = mask & 7;
  let remainder = data;
  for (let i = 0; i < 10; i++) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  }
  const bits = ((data << 10) | remainder) ^ 0x5412;
  const bit = index => (bits >>> index) & 1;
  for (let i = 0; i <= 5; i++) setFunction(matrix, 8, i, bit(i));
  setFunction(matrix, 8, 7, bit(6));
  setFunction(matrix, 8, 8, bit(7));
  setFunction(matrix, 7, 8, bit(8));
  for (let i = 9; i < 15; i++) setFunction(matrix, 14 - i, 8, bit(i));
  for (let i = 0; i < 8; i++) setFunction(matrix, size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i++) setFunction(matrix, 8, size - 15 + i, bit(i));
  setFunction(matrix, 8, size - 8, true);
}

function drawFunctionPatterns(matrix, version) {
  const { size } = matrix;
  for (let i = 0; i < size; i++) {
    setFunction(matrix, 6, i, i % 2 === 0);
    setFunction(matrix, i, 6, i % 2 === 0);
  }
  drawFinder(matrix, 3, 3);
  drawFinder(matrix, size - 4, 3);
  drawFinder(matrix, 3, size - 4);
  const positions = ALIGNMENT_PATTERN_POSITIONS[version];
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === positions.length - 1) || (i === positions.length - 1 && j === 0)) continue;
      drawAlignment(matrix, positions[i], positions[j]);
    }
  }
  drawFormatBits(matrix, 0);
}

function drawCodewords(matrix, codewords) {
  const { size, modules, functional } = matrix;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (functional[y][x] || bitIndex >= totalBits) continue;
        modules[y][x] = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
        bitIndex++;
      }
    }
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(matrix, mask) {
  const { size, modules, functional } = matrix;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!functional[y][x] && maskBit(mask, x, y)) modules[y][x] ^= 1;
    }
  }
}

function penaltyScore(matrix) {
  const { size, modules } = matrix;
  let score = 0;
  const runPenalty = length => (length >= 5 ? 3 + length - 5 : 0);
  for (let y = 0; y < size; y++) {
    let run = 1;
    for (let x = 1; x < size; x++) {
      if (modules[y][x] === modules[y][x - 1]) run++;
      else {
        score += runPenalty(run);
        run = 1;
      }
    }
    score += runPenalty(run);
  }
  for (let x = 0; x < size; x++) {
    let run = 1;
    for (let y = 1; y < size; y++) {
      if (modules[y][x] === modules[y - 1][x]) run++;
      else {
        score += runPenalty(run);
        run = 1;
      }
    }
    score += runPenalty(run);
  }
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y][x];
      if (color === modules[y][x + 1] && color === modules[y + 1][x] && color === modules[y + 1][x + 1]) score += 3;
    }
  }
  const finderPatterns = [[1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x <= size - 11; x++) {
      for (const pattern of finderPatterns) {
        let match = true;
        for (let i = 0; i < 11; i++) {
          if (modules[y][x + i] !== pattern[i]) { match = false; break; }
        }
        if (match) score += 40;
      }
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y <= size - 11; y++) {
      for (const pattern of finderPatterns) {
        let match = true;
        for (let i = 0; i < 11; i++) {
          if (modules[y + i][x] !== pattern[i]) { match = false; break; }
        }
        if (match) score += 40;
      }
    }
  }
  let dark = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) dark += modules[y][x];
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

export function makeQrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  const version = chooseVersion(bytes.length);
  const codewords = interleaveCodewords(buildDataCodewords(bytes, version), version);
  const size = version * 4 + 17;
  const matrix = createMatrix(size);
  drawFunctionPatterns(matrix, version);
  drawCodewords(matrix, codewords);
  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = {
      size,
      modules: matrix.modules.map(row => Uint8Array.from(row)),
      functional: matrix.functional.map(row => Uint8Array.from(row)),
    };
    applyMask(candidate, mask);
    drawFormatBits(candidate, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
  }
  applyMask(matrix, bestMask);
  drawFormatBits(matrix, bestMask);
  return { version, size, mask: bestMask, modules: matrix.modules };
}

export function qrSvg(text, { border = 4, pixelSize = 8 } = {}) {
  const { size, modules } = makeQrMatrix(text);
  const dimension = size + border * 2;
  let path = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y][x]) path += `M${x + border} ${y + border}h1v1h-1z`;
    }
  }
  const pixels = dimension * pixelSize;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dimension} ${dimension}" width="${pixels}" height="${pixels}" shape-rendering="crispEdges" role="img" aria-label="WT-TAC viewer pairing QR code"><rect width="${dimension}" height="${dimension}" fill="#ffffff"/><path d="${path}" fill="#111111"/></svg>`;
}
