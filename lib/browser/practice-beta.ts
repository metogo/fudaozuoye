export const PRACTICE_BETA_QUERY_KEY = "practice_beta";
const PRACTICE_BETA_STORAGE_KEY = "fdzy-practice-beta-v1";

function parseFlag(raw: string | null | undefined): boolean | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "true" || value === "on" || value === "beta") return true;
  if (value === "0" || value === "false" || value === "off") return false;
  return null;
}

/**
 * Resolves whether the printable variant practice sheet is enabled for this tab.
 * Enabled by default for all users regardless of path/query.
 * Supports `?practice_beta=0` as an instant per-tab kill-switch (re-enable via `?practice_beta=1`).
 */
export function resolvePracticeBetaEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const params = new URLSearchParams(window.location.search);
    const explicit = parseFlag(params.get(PRACTICE_BETA_QUERY_KEY));
    if (explicit !== null) {
      sessionStorage.setItem(PRACTICE_BETA_STORAGE_KEY, explicit ? "1" : "0");
      return explicit;
    }
    return sessionStorage.getItem(PRACTICE_BETA_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}
