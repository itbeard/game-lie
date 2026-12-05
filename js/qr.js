// QR -> SVG using the vendored qrcode-generator (global `qrcode`).
export function qrSvg(text, { dark = '#05070a', light = '#eafff3', margin = 2 } = {}) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    let run = 0;
    for (let c = 0; c <= n; c++) {
      const on = c < n && qr.isDark(r, c);
      if (on) run++;
      else if (run) {
        d += `M${c - run + margin} ${r + margin}h${run}v1h-${run}z`;
        run = 0;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR">`
    + `<rect width="${size}" height="${size}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}
