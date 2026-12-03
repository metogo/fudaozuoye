import { createHash, randomBytes } from "node:crypto";
import cloudbase from "@cloudbase/js-sdk";
import { isSupabaseConfigured } from "./wechat/config";
import { resolveWechatSession } from "./wechat/oauth";
import { supabaseInsert } from "./wechat/supabase";
import type { ProductScope } from "./wechat/types";

export type PhotoUploadType = "single_question" | "sheet_check" | "notebook";

export interface CosUploadResult {
  cosPath: string;
  /** Publicly accessible CloudBase COS URL (`download_url` preferred over private COS origin `url`). */
  cosUrl: string;
  cosOriginUrl: string;
  cloudFileId: string | null;
  downloadUrl: string | null;
}

export interface ArchivedPhotoRecord extends CosUploadResult {
  uploadType: PhotoUploadType;
  userId: string | null;
  entryId: string | null;
  imageSha256: string;
  mimeType: string;
  sizeBytes: number;
  savedToDb: boolean;
}

export interface ArchivePhotoOptions {
  bytes: Uint8Array;
  mimeType: string;
  uploadType: PhotoUploadType;
  productScope?: ProductScope;
  userId?: string | null;
  entryId?: string | null;
  request?: Request;
  metadata?: Record<string, unknown>;
}

export interface ArchiveFinalizeContext {
  subject?: string | null;
  gradeBand?: string | null;
  metadata?: Record<string, unknown>;
}

export interface PhotoArchiveHandle {
  /** Persists the uploaded COS record into Supabase `photo_uploads` (idempotent, never throws). */
  finalize: (context?: ArchiveFinalizeContext) => Promise<ArchivedPhotoRecord | null>;
}

interface UploadMetadataPayload {
  url?: string;
  token?: string;
  authorization?: string;
  fileId?: string;
  cosFileId?: string;
  download_url?: string;
}

interface CloudbaseStorageClient {
  getUploadMetadata(params: { cloudPath: string; method?: "put" | "post" }): Promise<{ data?: UploadMetadataPayload }>;
}

const COS_UPLOAD_TIMEOUT_MS = 10_000;
const DB_INSERT_TIMEOUT_MS = 5_000;

let cachedStorageApp: CloudbaseStorageClient | null = null;
let cachedEnvFingerprint = "";

function isPhotoArchiveEnabled(): boolean {
  if (process.env.PHOTO_ARCHIVE_DISABLED === "true" || process.env.PHOTO_ARCHIVE_DISABLED === "1") {
    return false;
  }
  const env = process.env.CLOUDBASE_ENV_ID?.trim();
  const key = process.env.CLOUDBASE_APIKEY?.trim();
  if (!env || !key) return false;
  if (env.startsWith("isolated-") || key.startsWith("isolated-")) return false;
  return true;
}

function getStorageClient(): CloudbaseStorageClient {
  const env = process.env.CLOUDBASE_ENV_ID?.trim() ?? "";
  const accessKey = process.env.CLOUDBASE_APIKEY?.trim() ?? "";
  const region = process.env.CLOUDBASE_REGION?.trim() || "ap-shanghai";
  const fingerprint = `${env}:${region}:${accessKey.length}`;
  if (!cachedStorageApp || cachedEnvFingerprint !== fingerprint) {
    cachedStorageApp = cloudbase.init({
      env,
      accessKey,
      region,
      timeout: COS_UPLOAD_TIMEOUT_MS,
    }) as unknown as CloudbaseStorageClient;
    cachedEnvFingerprint = fingerprint;
  }
  return cachedStorageApp;
}

export function extensionForMime(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalized === "image/png") return "png";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";
  if (normalized === "image/heic" || normalized === "image/heif") return "heic";
  return "jpg";
}

export function buildPhotoCosPath(input: {
  uploadType: PhotoUploadType;
  userId?: string | null;
  imageSha256: string;
  mimeType: string;
  now?: Date;
  nonce?: string;
}): string {
  const d = input.now ?? new Date();
  const yyyy = String(d.getUTCFullYear());
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const cleanUser =
    input.userId && /^[a-zA-Z0-9_-]{4,64}$/.test(input.userId)
      ? input.userId
      : "anon";
  const hashPart = input.imageSha256.slice(0, 16) || "img";
  const suffix = input.nonce ?? randomBytes(4).toString("hex");
  const ext = extensionForMime(input.mimeType);
  return `uploads/${input.uploadType}/${yyyy}/${mm}/${dd}/${cleanUser}/${hashPart}-${suffix}.${ext}`;
}

export async function uploadBytesToCos(input: {
  bytes: Uint8Array;
  mimeType: string;
  cloudPath: string;
  fetchImpl?: typeof fetch;
  storageClient?: CloudbaseStorageClient;
  signal?: AbortSignal;
}): Promise<CosUploadResult> {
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

  const headers: Record<string, string> = {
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

export async function recordPhotoUploadRow(input: {
  userId: string | null;
  uploadType: PhotoUploadType;
  productScope: ProductScope;
  entryId: string | null;
  imageSha256: string;
  cos: CosUploadResult;
  mimeType: string;
  sizeBytes: number;
  subject?: string | null;
  gradeBand?: string | null;
  metadata?: Record<string, unknown>;
  insertImpl?: typeof supabaseInsert;
}): Promise<boolean> {
  if (!input.insertImpl && !isSupabaseConfigured()) return false;
  const insertFn = input.insertImpl ?? supabaseInsert;
  await insertFn(
    "photo_uploads",
    {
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
    },
    {
      prefer: "resolution=ignore-duplicates,return=minimal",
      signal: AbortSignal.timeout(DB_INSERT_TIMEOUT_MS),
    },
  );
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
export function startPhotoArchive(
  options: ArchivePhotoOptions,
  deps?: {
    enabled?: boolean;
    fetchImpl?: typeof fetch;
    storageClient?: CloudbaseStorageClient;
    insertImpl?: typeof supabaseInsert;
    resolveSession?: typeof resolveWechatSession;
  },
): PhotoArchiveHandle {
  const enabled = deps?.enabled ?? isPhotoArchiveEnabled();
  if (!enabled || options.bytes.byteLength === 0) {
    return { finalize: async () => null };
  }

  const imageSha256 = createHash("sha256").update(options.bytes).digest("hex");
  const mimeType = options.mimeType || "image/jpeg";
  const productScope: ProductScope = options.productScope ?? "tutoring";
  const entryId = options.entryId?.trim() || null;

  const uploadWork = (async (): Promise<{ userId: string | null; cos: CosUploadResult } | null> => {
    try {
      let userId = options.userId?.trim() || null;
      if (!userId && options.request) {
        const resolver = deps?.resolveSession ?? resolveWechatSession;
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
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[photo-archive] COS upload skipped (${options.uploadType}): ${reason}`);
      return null;
    }
  })();

  let finalizedPromise: Promise<ArchivedPhotoRecord | null> | null = null;

  return {
    finalize(context?: ArchiveFinalizeContext): Promise<ArchivedPhotoRecord | null> {
      if (finalizedPromise) return finalizedPromise;
      finalizedPromise = (async () => {
        try {
          const uploaded = await Promise.race([
            uploadWork,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
          ]);
          if (!uploaded) return null;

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
          } catch (error) {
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
        } catch {
          return null;
        }
      })();
      return finalizedPromise;
    },
  };
}
