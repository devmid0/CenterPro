(function () {
  const CP = (window.CenterPro = window.CenterPro || {});

  // =========================================================================
  // 1. Standard Code-39 Scannable SVG Barcode Generator
  // =========================================================================
  const CODE39_MAP = {
    '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn',
    '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw',
    '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', 'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw',
    'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn', 'F': 'nnwnwwnnn',
    'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn',
    'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn', 'N': 'nnnnwnnww',
    'O': 'wnnnwnnwn', 'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn',
    'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn', 'U': 'wwnnnnnnw', 'V': 'nwwnnnnnw',
    'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn', 'Z': 'nwwnwnnnn',
    '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '$': 'nwnwnwnnn',
    '/': 'nwnwnnnwn', '+': 'nwnnnwnwn', '%': 'nnnwnwnwn', '*': 'nwnnwnwnn',
  };

  function renderBarcodeSvg(rawValue) {
    const clean = String(rawValue || 'STU-1001')
      .toUpperCase()
      .replace(/[^0-9A-Z\-. $/+%]/g, '');
    const full = '*' + clean + '*';
    const narrow = 2;
    const wide = 5;
    const gap = 2;
    const height = 42;

    let x = 8;
    const rects = [];
    for (let i = 0; i < full.length; i++) {
      const pattern = CODE39_MAP[full[i]] || CODE39_MAP['-'];
      for (let j = 0; j < 9; j++) {
        const w = pattern[j] === 'w' ? wide : narrow;
        if (j % 2 === 0) {
          rects.push('<rect x="' + x + '" y="4" width="' + w + '" height="' + height + '" fill="#0f172a"/>');
        }
        x += w;
      }
      x += gap;
    }
    const totalW = x + 6;
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' 64" width="100%" height="56" role="img" aria-label="Barcode ' +
      CP.escapeHtml(clean) + '">' +
      '<rect width="' + totalW + '" height="64" fill="#ffffff"/>' +
      rects.join('') +
      '<text x="' + (totalW / 2) + '" y="59" text-anchor="middle" font-family="monospace" font-size="11" font-weight="700" fill="#0f172a">' +
      CP.escapeHtml(clean) + '</text></svg>'
    );
  }

  // =========================================================================
  // 2. Real Scannable QR Code Matrix SVG Generator (Version 2 / 3 Byte Mode)
  // =========================================================================
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGf() {
    let v = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = v;
      GF_LOG[v] = i;
      v <<= 1;
      if (v & 0x100) v ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const res = data.concat(new Array(ecLen).fill(0));
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(data.length);
  }

  // Version 2-L (25x25, 34 data codewords, 10 EC codewords) & Version 3-L (29x29, 55 data, 15 EC)
  const QR_SPECS = [
    { version: 2, size: 25, dataCw: 34, ecCw: 10, align: 18 },
    { version: 3, size: 29, dataCw: 55, ecCw: 15, align: 22 },
  ];

  function buildQrMatrix(text) {
    const bytes = Array.from(new TextEncoder().encode(String(text || 'CenterPro')));
    const spec = bytes.length <= 32 ? QR_SPECS[0] : QR_SPECS[1];
    const maxBytes = spec.dataCw - 2;
    const payload = bytes.slice(0, maxBytes);

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Byte mode indicator (0100) + length (8 bits)
    pushBits(0b0100, 4);
    pushBits(payload.length, 8);
    for (const b of payload) pushBits(b, 8);
    // Terminator
    for (let i = 0; i < 4 && bits.length < spec.dataCw * 8; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      dataBytes.push(byte);
    }
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (dataBytes.length < spec.dataCw) {
      dataBytes.push(padBytes[padIdx % 2]);
      padIdx++;
    }

    const ecBytes = rsRemainder(dataBytes, spec.ecCw);
    const allCodewords = dataBytes.concat(ecBytes);
    const allBits = [];
    for (const cw of allCodewords) {
      for (let b = 7; b >= 0; b--) allBits.push((cw >> b) & 1);
    }

    const N = spec.size;
    const mat = Array.from({ length: N }, () => new Array(N).fill(null));
    const fixed = Array.from({ length: N }, () => new Array(N).fill(false));

    function setMod(r, c, val, isFixed = true) {
      if (r < 0 || c < 0 || r >= N || c >= N) return;
      mat[r][c] = val ? 1 : 0;
      if (isFixed) fixed[r][c] = true;
    }

    function drawFinder(r0, c0) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || c < 0 || r >= N || c >= N) continue;
          const isSep = dr === -1 || dr === 7 || dc === -1 || dc === 7;
          const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setMod(r, c, !isSep && (isBorder || isCenter), true);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, N - 7);
    drawFinder(N - 7, 0);

    // Alignment pattern (center at spec.align, spec.align)
    const ar = spec.align;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
        setMod(ar + dr, ar + dc, on, true);
      }
    }

    // Timing patterns
    for (let i = 8; i < N - 8; i++) {
      const val = i % 2 === 0;
      if (!fixed[6][i]) setMod(6, i, val, true);
      if (!fixed[i][6]) setMod(i, 6, val, true);
    }

    // Dark module
    setMod(N - 8, 8, 1, true);

    // Reserve format info cells
    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) fixed[8][i] = true;
      if (!fixed[i][8]) fixed[i][8] = true;
    }
    for (let i = 0; i < 8; i++) {
      fixed[8][N - 1 - i] = true;
      fixed[N - 1 - i][8] = true;
    }

    // Place data bits (zigzag upward/downward)
    let bitIdx = 0;
    let upward = true;
    for (let col = N - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < N; step++) {
        const row = upward ? N - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (!fixed[row][c]) {
            const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
            // Apply mask 0: (row + c) % 2 === 0
            const masked = ((row + c) % 2 === 0) ? (bit ^ 1) : bit;
            mat[row][c] = masked;
          }
        }
      }
      upward = !upward;
    }

    // Format string for ECC L (01) + Mask 0 (000) -> 15 bits: 111011111000100
    const formatBits = '111011111000100'.split('').map(Number);
    const fmtCoords1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    const fmtCoords2 = [
      [N - 1, 8], [N - 2, 8], [N - 3, 8], [N - 4, 8], [N - 5, 8], [N - 6, 8], [N - 7, 8],
      [8, N - 8], [8, N - 7], [8, N - 6], [8, N - 5], [8, N - 4], [8, N - 3], [8, N - 2], [8, N - 1],
    ];
    for (let i = 0; i < 15; i++) {
      mat[fmtCoords1[i][0]][fmtCoords1[i][1]] = formatBits[i];
      mat[fmtCoords2[i][0]][fmtCoords2[i][1]] = formatBits[i];
    }

    return mat;
  }

  function renderQrSvg(value) {
    const mat = buildQrMatrix(value);
    const N = mat.length;
    const quiet = 2;
    const full = N + quiet * 2;
    const rects = [];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (mat[r][c] === 1) {
          rects.push('<rect x="' + (c + quiet) + '" y="' + (r + quiet) + '" width="1" height="1"/>');
        }
      }
    }
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + full + ' ' + full + '" width="100%" height="100%" shape-rendering="crispEdges" role="img" aria-label="QR Code">' +
      '<rect width="' + full + '" height="' + full + '" fill="#ffffff"/>' +
      '<g fill="#0f172a">' + rects.join('') + '</g></svg>'
    );
  }

  CP.renderBarcodeSvg = renderBarcodeSvg;
  CP.renderQrSvg = renderQrSvg;
})();
