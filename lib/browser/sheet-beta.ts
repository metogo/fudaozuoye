export const SHEET_BETA_QUERY_KEY = "sheet_beta";
const SHEET_BETA_STORAGE_KEY = "fdzy-sheet-beta-v1";

function parseSheetBetaFlag(raw: string | null | undefined): boolean | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true" || value === "on" || value === "beta") return true;
  if (value === "0" || value === "false" || value === "off") return false;
  return null;
}

/**
 * Resolves whether the whole-sheet homework check (labeled 内测) is enabled for this tab.
 * Enabled by default for all users regardless of path/query.
 * Supports `?sheet_beta=0` as an instant per-tab kill-switch (re-enable via `?sheet_beta=1`).
 */
export function resolveSheetCheckBetaEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = parseSheetBetaFlag(params.get(SHEET_BETA_QUERY_KEY));
    if (fromUrl !== null) {
      sessionStorage.setItem(SHEET_BETA_STORAGE_KEY, fromUrl ? "1" : "0");
      return fromUrl;
    }
    return sessionStorage.getItem(SHEET_BETA_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}
