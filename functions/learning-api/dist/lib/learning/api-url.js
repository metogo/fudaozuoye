"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.learningApiUrl = learningApiUrl;
/** The custom domain already routes /api to CloudBase. Keep its Strict cookies first-party. */
function learningApiUrl(path) {
    const configuredBase = process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/, "");
    if (typeof window !== "undefined") {
        const { hostname } = window.location;
        if (hostname === "fudaozuoye.com" || hostname === "www.fudaozuoye.com") {
            return `/api${path}`;
        }
        if (configuredBase &&
            /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(configuredBase) &&
            hostname &&
            hostname !== "localhost" &&
            hostname !== "127.0.0.1") {
            return `${configuredBase.replace(/^http:\/\/(localhost|127\.0\.0\.1)/, `http://${hostname}`)}${path}`;
        }
    }
    return `${configuredBase ?? "/api"}${path}`;
}
