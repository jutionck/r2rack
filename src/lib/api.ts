import { invoke } from "@tauri-apps/api/core";

export interface Account {
  id: string;
  name: string;
  accountId: string;
  accessKeyId: string;
  color: string;
  buckets: string[];
  createdAt: number;
  updatedAt: number;
}

export interface AccountInput {
  name: string;
  accountId: string;
  accessKeyId: string;
  /** Required on create; empty on update keeps the stored secret. */
  secretAccessKey?: string;
  color: string;
  buckets: string[];
}

export interface TestResult {
  ok: boolean;
  mode: "all" | "scoped" | null;
  buckets: string[];
  message: string;
}

export interface BucketInfo {
  name: string;
  created: number | null;
}

export interface BucketList {
  buckets: BucketInfo[];
  source: "all" | "manual";
}

export interface FolderEntry {
  prefix: string;
  name: string;
}

export interface ObjectEntry {
  key: string;
  name: string;
  size: number;
  lastModified: number | null;
  etag: string | null;
}

export interface ObjectPage {
  folders: FolderEntry[];
  objects: ObjectEntry[];
  nextToken: string | null;
}

export interface ObjectMeta {
  key: string;
  size: number;
  contentType: string | null;
  lastModified: number | null;
  etag: string | null;
  metadata: Record<string, string>;
}

export interface TextPreview {
  text: string;
  truncated: boolean;
}

export interface DownloadProgress {
  transferId: string;
  received: number;
  total: number;
}

export const api = {
  listAccounts: () => invoke<Account[]>("list_accounts"),
  createAccount: (input: AccountInput) => invoke<Account>("create_account", { input }),
  updateAccount: (id: string, input: AccountInput) =>
    invoke<Account>("update_account", { id, input }),
  deleteAccount: (id: string) => invoke<void>("delete_account", { id }),
  testConnection: (input: AccountInput, id?: string) =>
    invoke<TestResult>("test_connection", { input, id: id ?? null }),
  testAccount: (id: string) => invoke<TestResult>("test_account", { id }),
  listBuckets: (id: string) => invoke<BucketList>("list_buckets", { id }),
  listObjects: (id: string, bucket: string, prefix: string, continuationToken?: string) =>
    invoke<ObjectPage>("list_objects", {
      id,
      bucket,
      prefix,
      continuationToken: continuationToken ?? null,
    }),
  headObject: (id: string, bucket: string, key: string) =>
    invoke<ObjectMeta>("head_object", { id, bucket, key }),
  presignObject: (id: string, bucket: string, key: string) =>
    invoke<string>("presign_object", { id, bucket, key }),
  previewText: (id: string, bucket: string, key: string) =>
    invoke<TextPreview>("preview_text", { id, bucket, key }),
  downloadObject: (transferId: string, id: string, bucket: string, key: string, dest: string) =>
    invoke<void>("download_object", { transferId, id, bucket, key, dest }),
  cancelDownload: (transferId: string) => invoke<void>("cancel_download", { transferId }),
};

/** Tauri rejects with the serialized AppError (a string). */
export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
