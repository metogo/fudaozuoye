export interface ExportedPracticePage {
  label: string;
  pngDataUrl: string;
  jpegDataUrl: string;
  width: number;
  height: number;
}

const EXPORT_SHEET_WIDTH_PX = 720;
const EXPORT_PIXEL_RATIO = 2;
const EXPORT_TIMEOUT_MS = 18_000;

/** Standard A4 portrait dimensions in PDF points (72 pt/in). */
const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const A4_MARGIN_PT = 24;

export function isWeChatBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return /MicroMessenger/i.test(navigator.userAgent || "");
}

export function isRestrictedPrintWebView(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /MicroMessenger|QQ\/|Weibo|DingTalk|Feishu|Lark/i.test(ua);
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

async function captureElementToCanvas(element: HTMLElement): Promise<HTMLCanvasElement> {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    await document.fonts.ready.catch(() => undefined);
  }
  const { toCanvas } = await import("html-to-image");
  const filter = (node: HTMLElement) =>
    !(node instanceof Element && node.matches(".katex-mathml,[data-export-exclude]"));

  const stage = document.createElement("div");
  stage.setAttribute("aria-hidden", "true");
  stage.style.cssText = [
    "position:fixed",
    "left:-12000px",
    "top:0",
    `width:${EXPORT_SHEET_WIDTH_PX}px`,
    "background:#ffffff",
    "pointer-events:none",
    "z-index:-1",
    "opacity:1",
  ].join(";");

  const clone = element.cloneNode(true) as HTMLElement;
  clone.classList.remove("is-hidden-screen");
  clone.classList.add("is-visible-screen");
  clone.style.display = "flex";
  clone.style.width = `${EXPORT_SHEET_WIDTH_PX}px`;
  clone.style.maxWidth = `${EXPORT_SHEET_WIDTH_PX}px`;
  clone.style.margin = "0";
  clone.style.borderRadius = "0";
  clone.style.boxShadow = "none";
  clone.style.border = "1px solid #e6e2d6";
  clone.style.background = "#ffffff";
  clone.style.flexShrink = "0";
  clone.style.height = "auto";

  stage.appendChild(clone);
  document.body.appendChild(stage);

  try {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const height = Math.max(200, Math.ceil(clone.scrollHeight));
    const baseOptions = {
      backgroundColor: "#ffffff",
      pixelRatio: EXPORT_PIXEL_RATIO,
      width: EXPORT_SHEET_WIDTH_PX,
      height,
      cacheBust: false,
      filter,
    };

    try {
      return await withTimeout(
        toCanvas(clone, baseOptions),
        EXPORT_TIMEOUT_MS,
        "高清卷面渲染超时，请重试。",
      );
    } catch {
      // Fallback if WebView blocks cross-origin font CSS serialization.
      return await withTimeout(
        toCanvas(clone, { ...baseOptions, skipFonts: true }),
        EXPORT_TIMEOUT_MS,
        "高清卷面渲染失败，请重试。",
      );
    }
  } finally {
    stage.remove();
  }
}

export async function renderPracticeSheetImages(params: {
  paperEl: HTMLElement | null;
  answersEl: HTMLElement | null;
  includeAnswers: boolean;
}): Promise<ExportedPracticePage[]> {
  const targets: Array<{ label: string; el: HTMLElement }> = [];
  if (params.paperEl) {
    targets.push({ label: "第 1 页 · 试卷正面（给孩子写）", el: params.paperEl });
  }
  if (params.includeAnswers && params.answersEl) {
    targets.push({ label: "第 2 页 · 独立参考答案与解析", el: params.answersEl });
  }
  if (targets.length === 0) {
    throw new Error("未找到可导出的试卷内容，请稍后重试。");
  }

  const pages: ExportedPracticePage[] = [];
  for (const target of targets) {
    const canvas = await captureElementToCanvas(target.el);
    if (!canvas.width || !canvas.height) {
      throw new Error("卷面尺寸异常，请重试导出。");
    }
    pages.push({
      label: target.label,
      pngDataUrl: canvas.toDataURL("image/png"),
      jpegDataUrl: canvas.toDataURL("image/jpeg", 0.92),
      width: canvas.width,
      height: canvas.height,
    });
  }
  return pages;
}

function base64ToUint8Array(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function slicePageIntoA4Jpegs(
  page: ExportedPracticePage,
): Promise<Array<{ bytes: Uint8Array; width: number; height: number }>> {
  const usableW = A4_WIDTH_PT - A4_MARGIN_PT * 2;
  const usableH = A4_HEIGHT_PT - A4_MARGIN_PT * 2;
  const maxSliceHeightPx = Math.floor((page.width * usableH) / usableW);

  if (page.height <= maxSliceHeightPx * 1.04 || typeof document === "undefined") {
    return [{ bytes: base64ToUint8Array(page.jpegDataUrl), width: page.width, height: page.height }];
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("分页渲染失败"));
    el.src = page.pngDataUrl;
  });

  const slices: Array<{ bytes: Uint8Array; width: number; height: number }> = [];
  let offsetY = 0;
  while (offsetY < img.naturalHeight) {
    const sliceH = Math.min(maxSliceHeightPx, img.naturalHeight - offsetY);
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = sliceH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return [{ bytes: base64ToUint8Array(page.jpegDataUrl), width: page.width, height: page.height }];
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, offsetY, img.naturalWidth, sliceH, 0, 0, canvas.width, sliceH);
    const jpegUrl = canvas.toDataURL("image/jpeg", 0.92);
    slices.push({
      bytes: base64ToUint8Array(jpegUrl),
      width: canvas.width,
      height: canvas.height,
    });
    offsetY += sliceH;
  }
  return slices;
}

/**
 * Builds a minimal standards-compliant PDF 1.4 Blob with standard A4 portrait pages
 * embedding each rendered JPEG slice via DCTDecode (zero external PDF library needed).
 */
export async function buildA4PdfBlob(pages: readonly ExportedPracticePage[]): Promise<Blob> {
  const slices: Array<{ bytes: Uint8Array; width: number; height: number }> = [];
  for (const page of pages) {
    const pageSlices = await slicePageIntoA4Jpegs(page);
    slices.push(...pageSlices);
  }
  if (slices.length === 0) {
    throw new Error("没有可写入 PDF 的页面。");
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 unused
  let byteLength = 0;

  const pushStr = (str: string) => {
    const bytes = encoder.encode(str);
    chunks.push(bytes);
    byteLength += bytes.length;
  };
  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    byteLength += bytes.length;
  };

  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

  const pageObjIds: number[] = [];
  // Object 1 = Catalog, Object 2 = Pages, then for each slice:
  // imageObj = 3 + i*3, contentObj = 4 + i*3, pageObj = 5 + i*3
  const totalObjects = 2 + slices.length * 3;
  for (let i = 0; i < slices.length; i += 1) {
    pageObjIds.push(5 + i * 3);
  }

  const writeObj = (objNum: number, body: () => void) => {
    offsets[objNum] = byteLength;
    pushStr(`${objNum} 0 obj\n`);
    body();
    pushStr("\nendobj\n");
  };

  writeObj(1, () => {
    pushStr("<< /Type /Catalog /Pages 2 0 R >>");
  });

  writeObj(2, () => {
    pushStr(`<< /Type /Pages /Count ${pageObjIds.length} /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] >>`);
  });

  const usableW = A4_WIDTH_PT - A4_MARGIN_PT * 2;
  const usableH = A4_HEIGHT_PT - A4_MARGIN_PT * 2;

  slices.forEach((slice, idx) => {
    const imgObjId = 3 + idx * 3;
    const contentObjId = 4 + idx * 3;
    const pageObjId = 5 + idx * 3;

    const scale = Math.min(usableW / slice.width, usableH / slice.height);
    const drawW = +(slice.width * scale).toFixed(2);
    const drawH = +(slice.height * scale).toFixed(2);
    const x = +((A4_WIDTH_PT - drawW) / 2).toFixed(2);
    const y = +(A4_HEIGHT_PT - A4_MARGIN_PT - drawH).toFixed(2);

    writeObj(imgObjId, () => {
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${slice.width} /Height ${slice.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${slice.bytes.length} >>\nstream\n`,
      );
      pushBytes(slice.bytes);
      pushStr("\nendstream");
    });

    const contentStream = `q\n${drawW} 0 0 ${drawH} ${x} ${y} cm\n/Im0 Do\nQ\n`;
    const contentBytes = encoder.encode(contentStream);
    writeObj(contentObjId, () => {
      pushStr(`<< /Length ${contentBytes.length} >>\nstream\n`);
      pushBytes(contentBytes);
      pushStr("endstream");
    });

    writeObj(pageObjId, () => {
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT} ${A4_HEIGHT_PT}] /Resources << /XObject << /Im0 ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`,
      );
    });
  });

  const xrefOffset = byteLength;
  pushStr(`xref\n0 ${totalObjects + 1}\n`);
  pushStr("0000000000 65535 f \n");
  for (let id = 1; id <= totalObjects; id += 1) {
    const off = String(offsets[id] ?? 0).padStart(10, "0");
    pushStr(`${off} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
