import { ServiceError } from "../errors";
import { getSupabaseConfig } from "./config";

interface RequestOptions {
  method: "GET" | "POST" | "PATCH";
  path: string;
  body?: unknown;
  prefer?: string;
  signal?: AbortSignal;
}

export interface SupabaseErrorDetail {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
}

export class SupabaseClientError extends Error {
  readonly status: number;
  readonly pgCode?: string;

  constructor(message: string, status: number, pgCode?: string) {
    super(message);
    this.name = "SupabaseClientError";
    this.status = status;
    this.pgCode = pgCode;
  }
}

async function requestSupabase<T>(options: RequestOptions): Promise<T> {
  const { url, serviceRoleKey, timeoutMs } = getSupabaseConfig();
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  const headers: Record<string, string> = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    Accept: "application/json",
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.prefer) headers.Prefer = options.prefer;

  let response: Response;
  try {
    response = await fetch(`${url}/rest/v1/${options.path}`, {
      method: options.method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal,
    });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ServiceError(
      isTimeout ? "会员数据服务响应超时，请稍后重试。" : "暂时无法连接会员数据服务，请稍后重试。",
      503,
      "SUPABASE_UNAVAILABLE",
      true,
    );
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const detail = (parsed && typeof parsed === "object" ? parsed : {}) as SupabaseErrorDetail;
    throw new SupabaseClientError(
      detail.message || `Supabase request failed (${response.status})`,
      response.status,
      detail.code,
    );
  }

  return parsed as T;
}

export function supabaseRpc<T>(fnName: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
  return requestSupabase<T>({
    method: "POST",
    path: `rpc/${encodeURIComponent(fnName)}`,
    body: params,
    signal,
  });
}

export function supabaseSelect<T>(table: string, query: string, signal?: AbortSignal): Promise<T[]> {
  return requestSupabase<T[]>({
    method: "GET",
    path: `${encodeURIComponent(table)}?${query}`,
    signal,
  });
}

export function supabaseInsert<T>(
  table: string,
  row: Record<string, unknown> | Record<string, unknown>[],
  options: { prefer?: string; signal?: AbortSignal } = {},
): Promise<T> {
  return requestSupabase<T>({
    method: "POST",
    path: encodeURIComponent(table),
    body: row,
    prefer: options.prefer ?? "return=representation",
    signal: options.signal,
  });
}

export function supabaseUpdate<T>(
  table: string,
  matchQuery: string,
  patch: Record<string, unknown>,
  options: { prefer?: string; signal?: AbortSignal } = {},
): Promise<T> {
  return requestSupabase<T>({
    method: "PATCH",
    path: `${encodeURIComponent(table)}?${matchQuery}`,
    body: patch,
    prefer: options.prefer ?? "return=representation",
    signal: options.signal,
  });
}
