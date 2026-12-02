export type SheetCropBand = "full" | "top" | "bottom";
export type SheetRotationDeg = 0 | 90 | 180 | 270;

const MAX_DIMENSION = 1440;
const FAST_PASS_BYTES = 320 * 1024;
const TARGET_COMPRESSED_BYTES = 380 * 1024;
const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;

export async function inspectSheetImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof window === "undefined" || !file.type.startsWith("image/")) return null;
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("照片无法读取"));
      el.src = objectUrl;
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Prepares a worksheet image for upload: applies optional 90-degree rotation and
 * top/bottom half-page cropping (for dense sheets), then caps longest edge to 1920px.
 */
export async function prepareSheetUploadFile(
  file: File,
  options: { rotationDeg?: SheetRotationDeg; cropBand?: SheetCropBand } = {},
): Promise<File> {
  const rotationDeg = options.rotationDeg ?? 0;
  const cropBand = options.cropBand ?? "full";
  if (typeof window === "undefined" || typeof document === "undefined") return file;
  if (!file.type.startsWith("image/")) throw new Error("请选择图片格式的作业或试卷照片。");

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("照片无法读取，请换一张清晰图片重试。"));
        el.src = objectUrl;
      });
      const longest = Math.max(img.naturalWidth, img.naturalHeight);
      const needsTransform = rotationDeg !== 0 || cropBand !== "full";
      if (
        !needsTransform &&
        longest <= MAX_DIMENSION &&
        file.size <= FAST_PASS_BYTES &&
        (file.type === "image/jpeg" || file.type === "image/webp")
      ) {
        return file;
      }

      // Step 1: render full image with rotation applied
      const swapped = rotationDeg === 90 || rotationDeg === 270;
      const rotW = swapped ? img.naturalHeight : img.naturalWidth;
      const rotH = swapped ? img.naturalWidth : img.naturalHeight;

      // Step 2: compute crop band on rotated coordinates (with slight 6% overlap so mid-page questions aren't sliced)
      const sy = cropBand === "bottom" ? Math.floor(rotH * 0.44) : 0;
      const sh = cropBand === "top"
        ? Math.ceil(rotH * 0.56)
        : cropBand === "bottom"
          ? rotH - sy
          : rotH;

      const targetLongest = Math.max(rotW, sh);
      const scale = targetLongest > MAX_DIMENSION ? MAX_DIMENSION / targetLongest : 1;
      const outW = Math.max(1, Math.round(rotW * scale));
      const outH = Math.max(1, Math.round(sh * scale));

      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, outW, outH);
      ctx.save();
      ctx.scale(scale, scale);
      ctx.translate(0, -sy);
      ctx.translate(rotW / 2, rotH / 2);
      ctx.rotate((rotationDeg * Math.PI) / 180);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      ctx.restore();

      // Adaptive JPEG compression: keep handwriting razor-sharp while shrinking mobile upload & VLM prefill payload ~5-8x.
      let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.78));
      if (blob && blob.size > TARGET_COMPRESSED_BYTES) {
        const leaner = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.68));
        if (leaner && leaner.size < blob.size) blob = leaner;
      }
      if (!blob) return file;
      return new File([blob], "sheet-check.jpg", { type: "image/jpeg" });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch (error) {
    if (
      rotationDeg === 0 &&
      cropBand === "full" &&
      file.size <= MAX_UPLOAD_BYTES &&
      ["image/jpeg", "image/png", "image/webp"].includes(file.type)
    ) {
      return file;
    }
    throw error instanceof Error ? error : new Error("照片处理失败，请重新拍摄或选择图片。");
  }
}

export async function fetchDemoSheetFile(): Promise<File> {
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";
  const response = await fetch(`${basePath}/samples/sheet-check-demo.jpg`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error("示例试卷加载失败，请稍后重试或直接拍摄自己的作业。");
  }
  const blob = await response.blob();
  return new File([blob], "grade4-math-demo.jpg", { type: blob.type || "image/jpeg" });
}
