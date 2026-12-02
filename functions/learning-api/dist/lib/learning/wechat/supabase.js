"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SupabaseClientError = void 0;
exports.supabaseRpc = supabaseRpc;
exports.supabaseSelect = supabaseSelect;
exports.supabaseInsert = supabaseInsert;
exports.supabaseUpdate = supabaseUpdate;
const errors_1 = require("../errors");
const config_1 = require("./config");
class SupabaseClientError extends Error {
    status;
    pgCode;
    constructor(message, status, pgCode) {
        super(message);
        this.name = "SupabaseClientError";
        this.status = status;
        this.pgCode = pgCode;
    }
}
exports.SupabaseClientError = SupabaseClientError;
async function requestSupabase(options) {
    const { url, serviceRoleKey, timeoutMs } = (0, config_1.getSupabaseConfig)();
    const signal = options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);
    const headers = {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Accept: "application/json",
    };
    if (options.body !== undefined)
        headers["Content-Type"] = "application/json";
    if (options.prefer)
        headers.Prefer = options.prefer;
    let response;
    try {
        response = await fetch(`${url}/rest/v1/${options.path}`, {
            method: options.method,
            headers,
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
            signal,
        });
    }
    catch (error) {
        const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        throw new errors_1.ServiceError(isTimeout ? "会员数据服务响应超时，请稍后重试。" : "暂时无法连接会员数据服务，请稍后重试。", 503, "SUPABASE_UNAVAILABLE", true);
    }
    if (response.status === 204)
        return undefined;
    const text = await response.text();
    let parsed = null;
    if (text) {
        try {
            parsed = JSON.parse(text);
        }
        catch {
            parsed = null;
        }
    }
    if (!response.ok) {
        const detail = (parsed && typeof parsed === "object" ? parsed : {});
        throw new SupabaseClientError(detail.message || `Supabase request failed (${response.status})`, response.status, detail.code);
    }
    return parsed;
}
function supabaseRpc(fnName, params = {}, signal) {
    return requestSupabase({
        method: "POST",
        path: `rpc/${encodeURIComponent(fnName)}`,
        body: params,
        signal,
    });
}
function supabaseSelect(table, query, signal) {
    return requestSupabase({
        method: "GET",
        path: `${encodeURIComponent(table)}?${query}`,
        signal,
    });
}
function supabaseInsert(table, row, options = {}) {
    return requestSupabase({
        method: "POST",
        path: encodeURIComponent(table),
        body: row,
        prefer: options.prefer ?? "return=representation",
        signal: options.signal,
    });
}
function supabaseUpdate(table, matchQuery, patch, options = {}) {
    return requestSupabase({
        method: "PATCH",
        path: `${encodeURIComponent(table)}?${matchQuery}`,
        body: patch,
        prefer: options.prefer ?? "return=representation",
        signal: options.signal,
    });
}
