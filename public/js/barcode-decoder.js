(function () {
  const CP = (window.CenterPro = window.CenterPro || {});

  const DESIRED_FORMATS = ['qr_code', 'code_128', 'code_39'];

  async function isNativeSupported() {
    if (!('BarcodeDetector' in window)) return false;
    try {
      if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        return DESIRED_FORMATS.every((fmt) => supported.includes(fmt));
      }
      return true;
    } catch {
      return false;
    }
  }

  async function createScanner() {
    const nativeOk = await isNativeSupported();
    if (nativeOk) {
      try {
        const detector = new window.BarcodeDetector({ formats: DESIRED_FORMATS });
        return {
          mode: 'native',
          async detect(videoEl) {
            if (!videoEl || videoEl.readyState < 2) return null;
            try {
              const codes = await detector.detect(videoEl);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                return String(codes[0].rawValue).trim();
              }
              return null;
            } catch {
              return null;
            }
          },
        };
      } catch {
        // fallback to self-hosted ZXing
      }
    }

    if (window.CenterProZXing && typeof window.CenterProZXing.decodeCanvas === 'function') {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      return {
        mode: 'zxing',
        async detect(videoEl) {
          if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
            return null;
          }
          const maxW = 640;
          const scale = videoEl.videoWidth > maxW ? maxW / videoEl.videoWidth : 1;
          const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
          const h = Math.max(1, Math.round(videoEl.videoHeight * scale));
          if (canvas.width !== w) canvas.width = w;
          if (canvas.height !== h) canvas.height = h;
          ctx.drawImage(videoEl, 0, 0, w, h);
          return window.CenterProZXing.decodeCanvas(canvas);
        },
      };
    }

    return {
      mode: 'none',
      async detect() {
        return null;
      },
    };
  }

  CP.BarcodeDecoder = {
    isNativeSupported,
    createScanner,
  };
})();
