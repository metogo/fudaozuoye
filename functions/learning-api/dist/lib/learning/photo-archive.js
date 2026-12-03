"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.extensionForMime = extensionForMime;
exports.buildPhotoCosPath = buildPhotoCosPath;
exports.uploadBytesToCos = uploadBytesToCos;
exports.recordPhotoUploadRow = recordPhotoUploadRow;
exports.startPhotoArchive = startPhotoArchive;
const node_crypto_1 = require("node:crypto");
const js_sdk_1 = __importDefault(require("@cloudbase/js-sdk"));
const config_1 = require("./wechat/config");
const oauth_1 = require("./wechat/oauth");
const supabase_1 = require("./wechat/supabase");
const COS_UPLOAD_TIMEOUT_MS = 10_000;
const DB_INSERT_TIMEOUT_MS = 5_000;
let cachedStorageApp = null;
let cachedEnvFingerprint = "";
function isPhotoArchiveEnabled() {
    if (process.env.PHOTO_ARCHIVE_DISABLED === "true" || process.env.PHOTO_ARCHIVE_DISABLED === "1") {
        return false;
    }
    const env = process.env.CLOUDBASE_ENV_ID?.trim();
    const key = process.env.CLOUDBASE_APIKEY?.trim();
    if (!env || !key)
        return false;
    if (env.startsWith("isolated-") || key.startsWith("isolated-"))
        return false;
    return true;
}
function getStorageClient() {
    const env = process.env.CLOUDBASE_ENV_ID?.trim() ?? "";
    const accessKey = process.env.CLOUDBASE_APIKEY?.trim() ?? "";
    const region = process.env.CLOUDBASE_REGION?.trim() || "ap-shanghai";
    const fingerprint = `${env}:${region}:${accessKey.length}`;
    if (!cachedStorageApp || cachedEnvFingerprint !== fingerprint) {
        cachedStorageApp = js_sdk_1.default.init({
            env,
            accessKey,
            region,
            timeout: COS_UPLOAD_TIMEOUT_MS,
        });
        cachedEnvFingerprint = fingerprint;
    }
    return cachedStorageApp;
}
function extensionForMime(mimeType) {
    const normalized = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
    if (normalized === "image/png")
        return "png";
    if (normalized === "image/webp")
        return "webp";
    if (normalized === "image/gif")
        return "gif";
    if (normalized === "image/heic" || normalized === "image/heif")
        return "heic";
    return "jpg";
}
function buildPhotoCosPath(input) {
    const d = input.now ?? new Date();
    const yyyy = String(d.getUTCFullYear());
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const cleanUser = input.userId && /^[a-zA-Z0-9_-]{4,64}$/.test(input.userId)
        ? input.userId
        : "anon";
    const hashPart = input.imageSha256.slice(0, 16) || "img";
    const suffix = input.nonce ?? (0, node_crypto_1.randomBytes)(4).toString("hex");
    const ext = extensionForMime(input.mimeType);
    return `uploads/${input.uploadType}/${yyyy}/${mm}/${dd}/${cleanUser}/${hashPart}-${suffix}.${ext}`;
}
async function uploadBytesToCos(input) {
    const client = input.storageClient ?? getStorageClient();
    const fetchFn = input.fetchImpl ?? fetch;
    const metaRes = await client.getUploadMetadata({
        cloudPath: input.cloudPath,
        method: "put",
    });
    const meta = metaRes?.data;
    if (!meta?.url || !meta.authorization || !meta.token) {
        throw new Error("COS_UPLOAD_METADATA_INCOMPLETE");
    }
    const headers = {
        Authorization: meta.authorization,
        "x-cos-security-token": meta.token,
        "Content-Type": input.mimeType || "image/jpeg",
    };
    if (meta.cosFileId) {
        headers["x-cos-meta-fileid"] = meta.cosFileId;
    }
    const timeoutSignal = AbortSignal.timeout(COS_UPLOAD_TIMEOUT_MS);
    const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
    const body = new Uint8Array(input.bytes);
    const putRes = await fetchFn(meta.url, {
        method: "PUT",
        headers,
        body,
        signal,
    });
    if (!putRes.ok) {
        throw new Error(`COS_PUT_FAILED_${putRes.status}`);
    }
    const downloadUrl = meta.download_url?.trim() || null;
    return {
        cosPath: input.cloudPath,
        cosUrl: downloadUrl || meta.url,
        cosOriginUrl: meta.url,
        cloudFileId: meta.fileId ?? null,
        downloadUrl,
    };
}
async function recordPhotoUploadRow(input) {
    if (!input.insertImpl && !(0, config_1.isSupabaseConfigured)())
        return false;
    const insertFn = input.insertImpl ?? supabase_1.supabaseInsert;
    await insertFn("photo_uploads", {
        user_id: input.userId,
        upload_type: input.uploadType,
        product_scope: input.productScope,
        entry_id: input.entryId,
        image_sha256: input.imageSha256,
        cos_path: input.cos.cosPath,
        cos_url: input.cos.cosUrl,
        cloud_file_id: input.cos.cloudFileId,
        download_url: input.cos.downloadUrl,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        subject: input.subject ?? null,
        grade_band: input.gradeBand ?? null,
        metadata: {
            ...(input.metadata ?? {}),
            cosOriginUrl: input.cos.cosOriginUrl,
        },
    }, {
        prefer: "resolution=ignore-duplicates,return=minimal",
        signal: AbortSignal.timeout(DB_INSERT_TIMEOUT_MS),
    });
    return true;
}
/**
 * Starts uploading the photo to Tencent COS immediately in the background (so it overlaps
 * with the AI call and adds ~0ms latency), and returns a `finalize()` handle that persists
 * the COS URL + uploadType (`single_question` | `sheet_check`) + recognized metadata into
 * Supabase `photo_uploads`.
 *
 * Strictly fault-isolated: COS or DB errors never propagate to break tutoring or grading.
 */
function startPhotoArchive(options, deps) {
    const enabled = deps?.enabled ?? isPhotoArchiveEnabled();
    if (!enabled || options.bytes.byteLength === 0) {
        return { finalize: async () => null };
    }
    const imageSha256 = (0, node_crypto_1.createHash)("sha256").update(options.bytes).digest("hex");
    const mimeType = options.mimeType || "image/jpeg";
    const productScope = options.productScope ?? "tutoring";
    const entryId = options.entryId?.trim() || null;
    const uploadWork = (async () => {
        try {
            let userId = options.userId?.trim() || null;
            if (!userId && options.request) {
                const resolver = deps?.resolveSession ?? oauth_1.resolveWechatSession;
                const session = await resolver(options.request).catch(() => null);
                userId = session?.user.id ?? null;
            }
            const cloudPath = buildPhotoCosPath({
                uploadType: options.uploadType,
                userId,
                imageSha256,
                mimeType,
            });
            const cos = await uploadBytesToCos({
                bytes: options.bytes,
                mimeType,
                cloudPath,
                fetchImpl: deps?.fetchImpl,
                storageClient: deps?.storageClient,
            });
            return { userId, cos };
        }
        catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`[photo-archive] COS upload skipped (${options.uploadType}): ${reason}`);
            return null;
        }
    })();
    let finalizedPromise = null;
    return {
        finalize(context) {
            if (finalizedPromise)
                return finalizedPromise;
            finalizedPromise = (async () => {
                try {
                    const uploaded = await Promise.race([
                        uploadWork,
                        new Promise((resolve) => setTimeout(() => resolve(null), 4_000)),
                    ]);
                    if (!uploaded)
                        return null;
                    let savedToDb = false;
                    try {
                        savedToDb = await recordPhotoUploadRow({
                            userId: uploaded.userId,
                            uploadType: options.uploadType,
                            productScope,
                            entryId,
                            imageSha256,
                            cos: uploaded.cos,
                            mimeType,
                            sizeBytes: options.bytes.byteLength,
                            subject: context?.subject ?? null,
                            gradeBand: context?.gradeBand ?? null,
                            metadata: {
                                ...(options.metadata ?? {}),
                                ...(context?.metadata ?? {}),
                            },
                            insertImpl: deps?.insertImpl,
                        });
                    }
                    catch (error) {
                        const reason = error instanceof Error ? error.message : String(error);
                        console.warn(`[photo-archive] DB insert skipped (${options.uploadType}): ${reason}`);
                    }
                    return {
                        ...uploaded.cos,
                        uploadType: options.uploadType,
                        userId: uploaded.userId,
                        entryId,
                        imageSha256,
                        mimeType,
                        sizeBytes: options.bytes.byteLength,
                        savedToDb,
                    };
                }
                catch {
                    return null;
                }
            })();
            return finalizedPromise;
        },
    };
}
