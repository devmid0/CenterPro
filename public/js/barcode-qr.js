(function () {
  const CP = (window.CenterPro = window.CenterPro || {});

  // =========================================================================
  // 1. Standard Code-128B Scannable Horizontal SVG Barcode Generator
  // =========================================================================
  const CODE128_PATTERNS = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
  ];

  function buildCode128Runs(rawValue) {
    const clean = String(rawValue || 'CP-000001').replace(/[^\x20-\x7E]/g, '') || 'CP-000001';
    const codes = [104]; // Start Code B
    let checksum = 104;

    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i) - 32;
      if (code >= 0 && code <= 94) {
        codes.push(code);
        checksum += code * (codes.length - 1);
      }
    }
    codes.push(checksum % 103);
    codes.push(106); // Stop

    const runs = [];
    let x = 0;
    for (const symIdx of codes) {
      const pattern = CODE128_PATTERNS[symIdx];
      for (let j = 0; j < pattern.length; j++) {
        const units = Number(pattern[j]);
        if (j % 2 === 0) {
          runs.push({ x, w: units });
        }
        x += units;
      }
    }
    return { clean, runs, totalUnits: x };
  }

  function renderCode128Svg(rawValue) {
    const { clean, runs, totalUnits } = buildCode128Runs(rawValue);
    const unit = 2;
    const barHeight = 42;
    const padX = 20; // 10x quiet zone
    const rects = runs.map(
      (r) => '<rect x="' + (padX + r.x * unit) + '" y="4" width="' + (r.w * unit) + '" height="' + barHeight + '" fill="#0f172a"/>'
    );

    const totalW = padX * 2 + totalUnits * unit;
    const esc = CP.escapeHtml ? CP.escapeHtml(clean) : clean;
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' 64" width="100%" height="56" shape-rendering="crispEdges" role="img" aria-label="Code 128 Barcode ' +
      esc + '">' +
      '<rect width="' + totalW + '" height="64" fill="#ffffff"/>' +
      rects.join('') +
      '<text x="' + (totalW / 2) + '" y="59" text-anchor="middle" font-family="monospace" font-size="11" font-weight="700" fill="#0f172a">' +
      esc + '</text></svg>'
    );
  }

  function renderBarcodeSvg(rawValue) {
    return renderCode128Svg(rawValue);
  }

  // =========================================================================
  // 2. Real Scannable QR Code Matrix SVG Generator (Version 2 / 3 / 4 Byte Mode)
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

  // Version 2-L (25x25), Version 3-L (29x29), Version 4-L (33x33)
  const QR_SPECS = [
    { version: 2, size: 25, dataCw: 34, ecCw: 10, align: 18 },
    { version: 3, size: 29, dataCw: 55, ecCw: 15, align: 22 },
    { version: 4, size: 33, dataCw: 80, ecCw: 20, align: 26 },
  ];

  function buildQrMatrix(text) {
    const bytes = Array.from(new TextEncoder().encode(String(text || 'CenterPro')));
    let spec = QR_SPECS[2];
    if (bytes.length <= 32) spec = QR_SPECS[0];
    else if (bytes.length <= 53) spec = QR_SPECS[1];

    const maxBytes = spec.dataCw - 2;
    const payload = bytes.slice(0, maxBytes);

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Byte mode indicator (0100) + length (8 bits for V1-V9)
    pushBits(0b0100, 4);
    pushBits(payload.length, 8);
    for (const b of payload) pushBits(b, 8);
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

    const ar = spec.align;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
        setMod(ar + dr, ar + dc, on, true);
      }
    }

    for (let i = 8; i < N - 8; i++) {
      const val = i % 2 === 0;
      if (!fixed[6][i]) setMod(6, i, val, true);
      if (!fixed[i][6]) setMod(i, 6, val, true);
    }

    setMod(N - 8, 8, 1, true);

    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) fixed[8][i] = true;
      if (!fixed[i][8]) fixed[i][8] = true;
    }
    for (let i = 0; i < 8; i++) {
      fixed[8][N - 1 - i] = true;
      fixed[N - 1 - i][8] = true;
    }

    const maskFns = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2 + (r * c) % 3) === 0,
      (r, c) => (((r * c) % 2 + (r * c) % 3) % 2) === 0,
      (r, c) => (((r + c) % 2 + (r * c) % 3) % 2) === 0,
    ];
    const formatStrings = [
      '111011111000100',
      '111001011110011',
      '111110110101010',
      '111100010011101',
      '110011000101111',
      '110001100011000',
      '110110001000001',
      '110100101110110',
    ];

    const fmtCoords1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    const fmtCoords2 = [
      [N - 1, 8], [N - 2, 8], [N - 3, 8], [N - 4, 8], [N - 5, 8], [N - 6, 8], [N - 7, 8],
      [8, N - 8], [8, N - 7], [8, N - 6], [8, N - 5], [8, N - 4], [8, N - 3], [8, N - 2], [8, N - 1],
    ];

    // Place unmasked data bits first
    const baseData = Array.from({ length: N }, () => new Array(N).fill(0));
    let bitIdx = 0;
    let upward = true;
    for (let col = N - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < N; step++) {
        const row = upward ? N - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (!fixed[row][c]) {
            baseData[row][c] = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
          }
        }
      }
      upward = !upward;
    }

    function penaltyScore(m) {
      let score = 0;
      for (let r = 0; r < N; r++) {
        let run = 1;
        for (let c = 1; c < N; c++) {
          if (m[r][c] === m[r][c - 1]) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score += 1;
          } else run = 1;
        }
      }
      for (let c = 0; c < N; c++) {
        let run = 1;
        for (let r = 1; r < N; r++) {
          if (m[r][c] === m[r - 1][c]) {
            run++;
            if (run === 5) score += 3;
            else if (run > 5) score += 1;
          } else run = 1;
        }
      }
      for (let r = 0; r < N - 1; r++) {
        for (let c = 0; c < N - 1; c++) {
          const v = m[r][c];
          if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
        }
      }
      return score;
    }

    let bestMat = null;
    let bestPenalty = Infinity;
    for (let maskIdx = 0; maskIdx < 8; maskIdx++) {
      const m = mat.map((row) => row.slice());
      const fn = maskFns[maskIdx];
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (!fixed[r][c]) {
            m[r][c] = fn(r, c) ? (baseData[r][c] ^ 1) : baseData[r][c];
          }
        }
      }
      const fBits = formatStrings[maskIdx];
      for (let i = 0; i < 15; i++) {
        const bit = Number(fBits[i]);
        m[fmtCoords1[i][0]][fmtCoords1[i][1]] = bit;
        m[fmtCoords2[i][0]][fmtCoords2[i][1]] = bit;
      }
      const pen = penaltyScore(m);
      if (pen < bestPenalty) {
        bestPenalty = pen;
        bestMat = m;
      }
    }

    return bestMat;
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

  CP.buildCode128Runs = buildCode128Runs;
  CP.buildQrMatrix = buildQrMatrix;
  CP.renderCode128Svg = renderCode128Svg;
  CP.renderBarcodeSvg = renderBarcodeSvg;
  CP.renderQrSvg = renderQrSvg;
})();
