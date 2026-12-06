// SVG card -> PNG, in the browser: the SVG is drawn into a canvas through an <img>, so the PNG is pixel for pixel the
// preview the person approved. Cards use system fonts only, which SVG images can use (web fonts they cannot).

/** A PNG Blob of an SVG string at its own size times `scale`. */
export async function svgToPng(svg, { scale = 1 } = {}) {
  const m = /viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/.exec(svg);
  const w = Math.round((m ? Number(m[1]) : 1080) * scale);
  const hgt = Math.round((m ? Number(m[2]) : 1080) * scale);
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.decoding = "async";
    img.width = w;
    img.height = hgt;
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = () => rej(new Error("The card could not be drawn."));
      img.src = url;
    });
    const c = document.createElement("canvas");
    c.width = w;
    c.height = hgt;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, w, hgt);
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("The card could not be saved."))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
