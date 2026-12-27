(function () {
  const CP = (window.CenterPro = window.CenterPro || {});

  // 300 DPI standard print constants
  const CR80_W_PX = 1011; // 85.6mm @ 300 DPI
  const CR80_H_PX = 638;  // 54.0mm @ 300 DPI
  const A4_W_PX = 2480;   // 210mm @ 300 DPI
  const A4_H_PX = 3508;   // 297mm @ 300 DPI

  const CR80_W_PT = 242.65; // 85.6mm in PDF points (1/72 in)
  const CR80_H_PT = 153.07; // 54.0mm in PDF points
  const A4_W_PT = 595.28;   // 210mm in PDF points
  const A4_H_PT = 841.89;   // 297mm in PDF points

  function fitText(ctx, text, maxWidth) {
    const raw = String(text || '');
    if (ctx.measureText(raw).width <= maxWidth) return raw;
    let lo = 0;
    let hi = raw.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(raw.slice(0, mid) + '…').width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return raw.slice(0, Math.max(1, lo)) + '…';
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawCropMarks(ctx, x, y, w, h) {
    const mark = 26;
    const gap = 8;
    ctx.save();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    // Top-left
    ctx.moveTo(x - gap - mark, y); ctx.lineTo(x - gap, y);
    ctx.moveTo(x, y - gap - mark); ctx.lineTo(x, y - gap);
    // Top-right
    ctx.moveTo(x + w + gap, y); ctx.lineTo(x + w + gap + mark, y);
    ctx.moveTo(x + w, y - gap - mark); ctx.lineTo(x + w, y - gap);
    // Bottom-left
    ctx.moveTo(x - gap - mark, y + h); ctx.lineTo(x - gap, y + h);
    ctx.moveTo(x, y + h + gap); ctx.lineTo(x, y + h + gap + mark);
    // Bottom-right
    ctx.moveTo(x + w + gap, y + h); ctx.lineTo(x + w + gap + mark, y + h);
    ctx.moveTo(x + w, y + h + gap); ctx.lineTo(x + w, y + h + gap + mark);
    ctx.stroke();
    ctx.restore();
  }

  function drawCr80Card(ctx, ox, oy, card, opts = {}) {
    const w = CR80_W_PX;
    const h = CR80_H_PX;
    const primary = opts.primaryColor || '#0f766e';
    const centerName = String(opts.centerName || card.centerName || 'سنتر برو');
    const barcodeVal = String(card.permanent_barcode || card.barcodeValue || card.student_code || 'CP-000001');
    const qrPayload = String(card.qrPayload || ((opts.slug || 'centerpro') + ':' + barcodeVal));

    ctx.save();
    // Card background & crisp cut outline
    ctx.fillStyle = '#ffffff';
    drawRoundedRectPath(ctx, ox, oy, w, h, 24);
    ctx.fill();
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.clip();

    // Header band
    const bandH = 122;
    ctx.fillStyle = primary;
    ctx.fillRect(ox, oy, w, bandH);

    // Header RTL center title & LTR ID CARD pill
    ctx.fillStyle = '#ffffff';
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.font = '800 36px "Alexandria", "IBM Plex Sans Arabic", sans-serif';
    ctx.fillText(fitText(ctx, centerName, w - 250), ox + w - 34, oy + bandH / 2);

    ctx.save();
    ctx.direction = 'ltr';
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    drawRoundedRectPath(ctx, ox + 30, oy + 34, 162, 52, 26);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '700 24px "IBM Plex Mono", monospace';
    ctx.fillText('ID CARD', ox + 111, oy + 61);
    ctx.restore();

    // Student Meta (RTL top-right inside body)
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#0f172a';
    ctx.font = '800 40px "IBM Plex Sans Arabic", "Alexandria", sans-serif';
    ctx.fillText(fitText(ctx, card.full_name || '', w - 80), ox + w - 36, oy + 174);

    ctx.fillStyle = '#475569';
    ctx.font = '600 27px "IBM Plex Sans Arabic", sans-serif';
    const gradeGroup = [card.grade || '', card.group_name || ''].filter(Boolean).join(' — ');
    ctx.fillText(fitText(ctx, gradeGroup, w - 80), ox + w - 36, oy + 228);

    ctx.save();
    ctx.direction = 'ltr';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 25px "IBM Plex Mono", monospace';
    const codeLine = [card.student_code || '', barcodeVal, card.branch_name || ''].filter(Boolean).join('  •  ');
    ctx.fillText(fitText(ctx, codeLine, w - 80), ox + w - 36, oy + 276);
    ctx.restore();

    // Bottom scan zone (crisp pure white box for codes)
    const codeZoneY = oy + 318;
    const codeZoneH = 290;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(ox + 26, codeZoneY, w - 52, codeZoneH);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.strokeRect(ox + 26, codeZoneY, w - 52, codeZoneH);

    // 1. Square QR Code (right side inside code zone)
    const qrBoxSize = 248;
    const qrX = ox + w - 42 - qrBoxSize;
    const qrY = codeZoneY + 21;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(qrX, qrY, qrBoxSize, qrBoxSize);

    if (typeof CP.buildQrMatrix === 'function') {
      const mat = CP.buildQrMatrix(qrPayload);
      const N = mat.length;
      const quiet = 2;
      const cell = Math.floor(qrBoxSize / (N + quiet * 2));
      const drawW = cell * (N + quiet * 2);
      const qOffX = qrX + Math.floor((qrBoxSize - drawW) / 2);
      const qOffY = qrY + Math.floor((qrBoxSize - drawW) / 2);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          if (mat[r][c] === 1) {
            ctx.fillRect(qOffX + (c + quiet) * cell, qOffY + (r + quiet) * cell, cell, cell);
          }
        }
      }
    }

    // 2. Wide Horizontal Code-128 Barcode (left side inside code zone)
    const barBoxX = ox + 42;
    const barBoxY = codeZoneY + 21;
    const barBoxW = qrX - barBoxX - 24;
    const barBoxH = 248;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(barBoxX, barBoxY, barBoxW, barBoxH);

    if (typeof CP.buildCode128Runs === 'function') {
      const { clean, runs, totalUnits } = CP.buildCode128Runs(barcodeVal);
      const quietUnits = 8;
      const unitPx = Math.max(2, Math.floor(barBoxW / (totalUnits + quietUnits * 2)));
      const symW = totalUnits * unitPx;
      const startX = barBoxX + Math.floor((barBoxW - symW) / 2);
      const barsY = barBoxY + 20;
      const barsH = 160;
      ctx.fillStyle = '#000000';
      for (const run of runs) {
        ctx.fillRect(startX + run.x * unitPx, barsY, run.w * unitPx, barsH);
      }
      ctx.save();
      ctx.direction = 'ltr';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 32px "IBM Plex Mono", monospace';
      ctx.fillText(clean, barBoxX + barBoxW / 2, barsY + barsH + 16);
      ctx.restore();
    }

    ctx.restore();
  }

  function canvasToJpegBytes(canvas, quality = 0.94) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('تعذر تحويل صفحة الطباعة لصورة'));
            return;
          }
          blob.arrayBuffer().then((ab) => resolve(new Uint8Array(ab))).catch(reject);
        },
        'image/jpeg',
        quality
      );
    });
  }

  function concatUint8(chunks) {
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  // Minimal zero-dependency PDF 1.4 writer wrapping crisp 300-DPI JPEG image pages
  function buildPdfFromJpegPages(pages) {
    const enc = new TextEncoder();
    const parts = [];
    const offsets = [0];
    let byteLen = 0;

    function pushBytes(u8) {
      parts.push(u8);
      byteLen += u8.length;
    }
    function pushText(str) {
      pushBytes(enc.encode(str));
    }

    pushText('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    // Objects: 1 = Catalog, 2 = Pages, then per page (3 objects: Image XObject, Content stream, Page)
    const totalPages = pages.length;
    const pageObjIds = [];
    for (let i = 0; i < totalPages; i++) {
      pageObjIds.push(3 + i * 3 + 2);
    }

    // Obj 1: Catalog
    offsets.push(byteLen);
    pushText('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    // Obj 2: Pages
    offsets.push(byteLen);
    pushText(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`);

    for (let i = 0; i < totalPages; i++) {
      const p = pages[i];
      const imgObjId = 3 + i * 3;
      const contentObjId = imgObjId + 1;
      const pageObjId = imgObjId + 2;

      // Image XObject
      offsets.push(byteLen);
      pushText(
        `${imgObjId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${p.pixelWidth} /Height ${p.pixelHeight} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.length} >>\nstream\n`
      );
      pushBytes(p.jpegBytes);
      pushText('\nendstream\nendobj\n');

      // Content stream scaling image to full page points
      const streamCmd = `q\n${p.ptWidth.toFixed(2)} 0 0 ${p.ptHeight.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ\n`;
      const streamBytes = enc.encode(streamCmd);
      offsets.push(byteLen);
      pushText(`${contentObjId} 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n`);
      pushBytes(streamBytes);
      pushText('\nendstream\nendobj\n');

      // Page object
      offsets.push(byteLen);
      pushText(
        `${pageObjId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.ptWidth.toFixed(2)} ${p.ptHeight.toFixed(2)}] ` +
        `/Resources << /XObject << /Im${i} ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
      );
    }

    const xrefStart = byteLen;
    pushText(`xref\n0 ${offsets.length}\n`);
    pushText('0000000000 65535 f \n');
    for (let id = 1; id < offsets.length; id++) {
      pushText(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
    }
    pushText(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

    return concatUint8(parts);
  }

  async function renderPdfBytesForCards({ cards, centerName, slug, primaryColor, layout = 'a4' }) {
    if (!Array.isArray(cards) || cards.length === 0) {
      throw new Error('لا توجد كروت للتصدير');
    }
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready.catch(() => {});
    }

    const pages = [];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    if (layout === 'pvc') {
      canvas.width = CR80_W_PX;
      canvas.height = CR80_H_PX;
      for (const card of cards) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, CR80_W_PX, CR80_H_PX);
        drawCr80Card(ctx, 0, 0, card, { centerName, slug, primaryColor });
        const jpegBytes = await canvasToJpegBytes(canvas, 0.95);
        pages.push({
          pixelWidth: CR80_W_PX,
          pixelHeight: CR80_H_PX,
          ptWidth: CR80_W_PT,
          ptHeight: CR80_H_PT,
          jpegBytes,
        });
      }
    } else {
      // A4 2x4 grid (8 CR80 cards per page with trim marks)
      canvas.width = A4_W_PX;
      canvas.height = A4_H_PX;
      const cols = 2;
      const rows = 4;
      const gapX = 110;
      const gapY = 120;
      const gridW = cols * CR80_W_PX + gapX;
      const gridH = rows * CR80_H_PX + (rows - 1) * gapY;
      const startX = Math.floor((A4_W_PX - gridW) / 2);
      const startY = Math.floor((A4_H_PX - gridH) / 2) + 45;
      const perPage = cols * rows;
      const totalSheets = Math.ceil(cards.length / perPage);

      for (let sheetIdx = 0; sheetIdx < totalSheets; sheetIdx++) {
        const slice = cards.slice(sheetIdx * perPage, (sheetIdx + 1) * perPage);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, A4_W_PX, A4_H_PX);

        // Top print-shop specification line
        ctx.save();
        ctx.fillStyle = '#334155';
        ctx.direction = 'rtl';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 30px "IBM Plex Sans Arabic", sans-serif';
        const stamp = new Date().toISOString().slice(0, 10);
        ctx.fillText(
          `${centerName || 'سنتر برو'} — ملف طباعة للمطبعة (${cards.length} كارت | ورقة ${sheetIdx + 1}/${totalSheets} | مقاس CR80 85.6×54 مم | قص على علامات الزوايا) — ${stamp}`,
          A4_W_PX / 2,
          96
        );
        ctx.restore();

        for (let i = 0; i < slice.length; i++) {
          const col = i % cols;
          const row = Math.floor(i / cols);
          const x = startX + col * (CR80_W_PX + gapX);
          const y = startY + row * (CR80_H_PX + gapY);
          drawCr80Card(ctx, x, y, slice[i], { centerName, slug, primaryColor });
          drawCropMarks(ctx, x, y, CR80_W_PX, CR80_H_PX);
        }

        const jpegBytes = await canvasToJpegBytes(canvas, 0.92);
        pages.push({
          pixelWidth: A4_W_PX,
          pixelHeight: A4_H_PX,
          ptWidth: A4_W_PT,
          ptHeight: A4_H_PT,
          jpegBytes,
        });
      }
    }

    return buildPdfFromJpegPages(pages);
  }

  function triggerBlobDownload(bytes, mimeType, filename) {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1000);
  }

  async function exportCardsPdf(options) {
    const pdfBytes = await renderPdfBytesForCards(options);
    const safeSlug = String(options.slug || 'center').replace(/[^a-z0-9_-]/gi, '');
    const stamp = new Date().toISOString().slice(0, 10);
    const defaultName =
      options.cards.length === 1 && options.singleCard
        ? `centerpro-card-${options.cards[0].permanent_barcode || options.cards[0].student_code || 'student'}.pdf`
        : `centerpro-cards-printshop-${safeSlug}-${options.cards.length}cards-${options.layout || 'a4'}-${stamp}.pdf`;
    triggerBlobDownload(pdfBytes, 'application/pdf', options.filename || defaultName);
    return { byteLength: pdfBytes.length, filename: options.filename || defaultName };
  }

  CP.CardExporter = {
    renderPdfBytesForCards,
    exportCardsPdf,
    buildPdfFromJpegPages,
  };
})();
