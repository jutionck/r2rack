import { invoke as tauriInvoke, type InvokeArgs } from "@tauri-apps/api/core";
import { isNetworkError, reportNetworkError, reportNetworkOk } from "./network";

/** Commands that talk to R2; their failures/successes feed the connection status. */
const REMOTE = new Set([
  "create_upload_link",
  "allow_upload_page",
  "test_connection",
  "test_account",
  "list_buckets",
  "list_objects",
  "head_object",
  "preview_text",
  "plan_upload",
  "plan_copy",
  "plan_delete",
  "plan_metadata",
  "plan_rename",
  "get_usage",
  "create_share_link",
  "create_bucket",
  "search_objects",
  "get_bucket_settings",
  "save_bucket_cors",
  "save_bucket_lifecycle",
  "plan_empty_bucket",
]);

async function invoke<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  try {
    const r = await tauriInvoke<T>(cmd, args);
    if (REMOTE.has(cmd)) reportNetworkOk();
    return r;
  } catch (e) {
    if (REMOTE.has(cmd) && isNetworkError(errorMessage(e))) reportNetworkError();
    throw e;
  }
}

export interface Account {
  id: string;
  name: string;
  accountId: string;
  accessKeyId: string;
  color: string;
  buckets: string[];
  /** An analytics token is stored, so usage can be shown. */
  hasAnalytics: boolean;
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
  /** Optional Cloudflare API token (Account Analytics Read); empty keeps the stored one. */
  analyticsToken?: string;
  clearAnalytics?: boolean;
}

export interface BucketUsage {
  name: string;
  bytes: number;
  objects: number;
}

/** Storage now and operations since the start of the month (UTC), from Cloudflare analytics. */
export interface Usage {
  bytes: number;
  objects: number;
  buckets: BucketUsage[];
  classA: number;
  classB: number;
  freeOps: number;
  monthStart: string;
  storageAt: string | null;
  fetchedAt: number;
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

export interface CorsRule {
  allowedOrigins: string[];
  allowedMethods: string[];
  allowedHeaders: string[];
  exposeHeaders: string[];
  maxAgeSeconds: number | null;
}

export interface UploadLink {
  link: string;
  /** The bucket's CORS lets the upload page send files. */
  corsReady: boolean;
  /** A file with this key exists and would be replaced. */
  exists: boolean;
}

export interface LifecycleRule {
  id: string;
  /** Folder the rule applies to; "" is the whole bucket. */
  prefix: string;
  enabled: boolean;
  expireDays: number | null;
  abortUploadDays: number | null;
  /** Has parts r2rack doesn't edit; saved back unchanged. */
  locked: boolean;
}

export interface BucketSettings {
  cors: CorsRule[];
  lifecycle: LifecycleRule[];
}

/** Search below a folder; `name` of each match is its path below that folder. */
export interface SearchResult {
  matches: ObjectEntry[];
  matchCount: number;
  scanned: number;
  complete: boolean;
  listCalls: number;
  indexedAt: number;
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
  cacheControl: string | null;
  contentDisposition: string | null;
  contentEncoding: string | null;
  contentLanguage: string | null;
  lastModified: number | null;
  etag: string | null;
  metadata: Record<string, string>;
}

/** Headers: omitted keeps the value, "" removes it, anything else replaces it. */
export interface MetaChanges {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  contentLanguage?: string;
  setMetadata?: Record<string, string>;
  removeMetadata?: string[];
  /** Start from no custom metadata (single-file edits send the whole list). */
  replaceMetadata?: boolean;
}

export interface TextPreview {
  text: string;
  truncated: boolean;
}

export type TransferMode = "file" | "folder" | "zip" | "upload" | "copy" | "move" | "rename" | "delete" | "metadata";
export type TransferStatus =
  | "queued"
  | "paused"
  | "listing"
  | "running"
  | "verifying"
  | "done"
  | "error"
  | "canceled";

export interface Job {
  id: string;
  mode: TransferMode;
  label: string;
  accountId: string;
  accountName: string;
  bucket: string;
  dest: string;
  status: TransferStatus;
  filesTotal: number;
  filesDone: number;
  filesSkipped: number;
  filesFailed: number;
  bytesTotal: number;
  bytesDone: number;
  /** Part of bytesDone that was already synced and skipped, not transferred. */
  bytesSkipped: number;
  error: string | null;
  failures: string[];
  createdAt: number;
  finishedAt: number | null;
  /** Where an upload, copy or move writes to. */
  target: Target | null;
  /** Saved, so it can be paused, resumed after a restart, or retried. */
  resumable: boolean;
  /** Check the destination after copying (migrations). */
  verify: boolean;
  /** Files the last check confirmed at the destination. */
  verified: number | null;
  originalsRetained: boolean;
}

export interface Target {
  accountId: string;
  accountName: string;
  bucket: string;
  prefix: string;
}

export interface CopyRequest {
  mode: "copy" | "move";
  srcAccountId: string;
  srcBucket: string;
  /** Stripped from source keys; the rest goes under dstPrefix. */
  basePrefix: string;
  /** Object keys, or prefixes ending in "/", under basePrefix. */
  selections: string[];
  dstAccountId: string;
  dstBucket: string;
  dstPrefix: string;
  label: string;
  /** Read from another S3-compatible service instead of srcAccountId (migration). */
  srcExternal?: SourceInfo | null;
}

/** An S3-compatible migration source; checked in Rust, the secret stays there. */
export interface SourceInfo {
  id: string;
  /** Empty means Amazon S3. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  pathStyle: boolean;
}

export interface SourceInput {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  pathStyle: boolean;
}

/** Files picked or dropped for upload; the paths stay in Rust. */
export interface SourceSet {
  token: string;
  names: string[];
  count: number;
}

/** What an upload, copy or move will do; shown before it starts. */
export interface PlanSummary {
  id: string;
  files: number;
  bytes: number;
  /** Keys relative to the target folder that already exist (first few). */
  existing: string[];
  existingCount: number;
  existingBytes: number;
  /** Local items that can't be uploaded, with the reason (first few). */
  rejected: string[];
  rejectedCount: number;
  /** Estimated billed requests for every file, and for only the files not there yet. */
  opsAll: Ops;
  opsNew: Ops;
}

export interface Ops {
  classA: number;
  classB: number;
}

export type ServerAuth = "key" | "agent" | "password";

/** One of your own servers, reached over SSH (SFTP). */
export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth: ServerAuth;
  keyPath: string | null;
  color: string;
  /** Folder to open first; empty = the login's home folder. */
  startDir: string;
  /** Trusted host key fingerprint (SHA256:…), unless ~/.ssh/known_hosts has it. */
  hostKey: string | null;
  /** A password or key passphrase is in the keychain. */
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ServerInput {
  name: string;
  host: string;
  port: number;
  username: string;
  auth: ServerAuth;
  keyPath?: string | null;
  /** Password or key passphrase; empty keeps the stored one. */
  secret?: string | null;
  clearSecret?: boolean;
  color: string;
  startDir: string;
  hostKey?: string | null;
}

export interface ServerTest {
  status: "ok" | "unknownHost" | "changedHost";
  fingerprint: string | null;
  home: string | null;
}

export interface ServerEntry {
  name: string;
  /** Absolute path on the server. */
  path: string;
  size: number;
  modified: number | null;
  /** A symbolic link. */
  link: boolean;
}

export interface ServerDir {
  path: string;
  folders: ServerEntry[];
  files: ServerEntry[];
}

export interface ServerFileInfo {
  path: string;
  size: number;
  modified: number | null;
  permissions: string | null;
  uid: number | null;
  gid: number | null;
  contentType: string | null;
}

export interface ServerDownloadRequest {
  serverId: string;
  mode: "file" | "folder";
  /** Remote folder stripped from paths (the folder shown). */
  base: string;
  /** Absolute paths; folders end with "/". */
  selections: string[];
  wrap: string | null;
  dest: string;
  label: string;
}

/** Copy or move files from one of your servers into a bucket. */
export interface ServerUploadRequest {
  mode: "copy" | "move";
  serverId: string;
  /** Remote folder stripped from paths to build keys (the folder shown). */
  base: string;
  /** Absolute paths; folders end with "/". */
  selections: string[];
  /** One selected folder: its files go straight under prefix (Migrate's "contents only"). */
  contents?: boolean;
  accountId: string;
  bucket: string;
  prefix: string;
  label: string;
}

export interface DownloadRequest {
  accountId: string;
  bucket: string;
  mode: TransferMode;
  /** Stripped from keys to build local paths / ZIP entry names. */
  basePrefix: string;
  /** Object keys, or prefixes ending in "/" ("" = whole bucket). */
  selections: string[];
  /** Optional top-level folder to put everything under. */
  wrap: string | null;
  /** File path (file/zip) or directory (folder). */
  dest: string;
  label: string;
}

/**
 * List calls are billed R2 Class A operations. Identical calls that are still in flight
 * (double click, React StrictMode effects) share one request.
 */
const inflight = new Map<string, Promise<unknown>>();
function shared<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const k = cmd + JSON.stringify(args);
  let p = inflight.get(k) as Promise<T> | undefined;
  if (!p) {
    p = invoke<T>(cmd, args).finally(() => inflight.delete(k));
    inflight.set(k, p);
  }
  return p;
}

export type PickKind = "file" | "folder" | "zip";

export const api = {
  listAccounts: () => invoke<Account[]>("list_accounts"),
  createAccount: (input: AccountInput) => invoke<Account>("create_account", { input }),
  updateAccount: (id: string, input: AccountInput) =>
    invoke<Account>("update_account", { id, input }),
  deleteAccount: (id: string) => invoke<void>("delete_account", { id }),
  testConnection: (input: AccountInput, id?: string) =>
    invoke<TestResult>("test_connection", { input, id: id ?? null }),
  testAccount: (id: string) => invoke<TestResult>("test_account", { id }),
  listBuckets: (id: string) => shared<BucketList>("list_buckets", { id }),
  listObjects: (id: string, bucket: string, prefix: string, continuationToken?: string) =>
    shared<ObjectPage>("list_objects", {
      id,
      bucket,
      prefix,
      continuationToken: continuationToken ?? null,
    }),
  headObject: (id: string, bucket: string, key: string) =>
    invoke<ObjectMeta>("head_object", { id, bucket, key }),
  /** contentType overrides the response type, e.g. force a PDF to render as a PDF. */
  presignObject: (id: string, bucket: string, key: string, contentType?: string) =>
    invoke<string>("presign_object", { id, bucket, key, contentType: contentType ?? null }),
  /** A download link for sharing, valid for `secs` seconds (60 s to 7 days). */
  /** The first search lists the folder recursively (Class A per 1,000 files); later ones use the index. */
  searchObjects: (id: string, bucket: string, prefix: string, query: string, more = false, refresh = false) =>
    invoke<SearchResult>("search_objects", { id, bucket, prefix, query, more, refresh }),
  forgetSearch: (id: string, bucket: string) => invoke<void>("forget_search", { id, bucket }),
  getBucketSettings: (id: string, bucket: string) => invoke<BucketSettings>("get_bucket_settings", { id, bucket }),
  /** An empty list removes the bucket's CORS configuration. */
  saveBucketCors: (id: string, bucket: string, rules: CorsRule[]) =>
    invoke<void>("save_bucket_cors", { id, bucket, rules }),
  /** Locked rules are kept exactly as they are on the bucket. An empty list removes all rules. */
  saveBucketLifecycle: (id: string, bucket: string, rules: LifecycleRule[]) =>
    invoke<void>("save_bucket_lifecycle", { id, bucket, rules }),
  /** Needs an Admin Read & Write token. */
  createBucket: (id: string, name: string) => invoke<void>("create_bucket", { id, name }),
  /** Lists the whole bucket; nothing is deleted until startPlan. With deleteBucket the bucket goes too. */
  planEmptyBucket: (accountId: string, bucket: string, deleteBucket: boolean) =>
    invoke<PlanSummary>("plan_empty_bucket", { accountId, bucket, deleteBucket }),
  /** Lists one object to check access; the secret is kept in Rust memory only. */
  checkS3Source: (input: SourceInput) => invoke<SourceInfo>("check_s3_source", { input }),
  /** Presigned PUT wrapped in a link to r2rack's upload page. */
  createUploadLink: (id: string, bucket: string, key: string, secs: number) =>
    invoke<UploadLink>("create_upload_link", { id, bucket, key, secs }),
  /** Adds a CORS rule for the upload page, keeping the bucket's other rules. */
  allowUploadPage: (id: string, bucket: string) => invoke<void>("allow_upload_page", { id, bucket }),
  createShareLink: (id: string, bucket: string, key: string, secs: number) =>
    invoke<string>("create_share_link", { id, bucket, key, secs }),
  previewText: (id: string, bucket: string, key: string) =>
    invoke<TextPreview>("preview_text", { id, bucket, key }),
  /** Native dialog in Rust; only a path picked here is accepted by enqueueDownload. */
  pickDestination: (kind: PickKind, defaultName?: string) =>
    invoke<string | null>("pick_destination", { kind, defaultName: defaultName ?? null }),
  enqueueDownload: (req: DownloadRequest) => invoke<Job>("enqueue_download", { req }),

  listServers: () => invoke<Server[]>("list_servers"),
  createServer: (input: ServerInput) => invoke<Server>("create_server", { input }),
  updateServer: (id: string, input: ServerInput) => invoke<Server>("update_server", { id, input }),
  deleteServer: (id: string) => invoke<void>("delete_server", { id }),
  testServer: (input: ServerInput, id?: string) => invoke<ServerTest>("test_server", { input, id: id ?? null }),
  listSshKeys: () => invoke<string[]>("list_ssh_keys"),
  pickSshKey: () => invoke<string | null>("pick_ssh_key"),
  listServerDir: (id: string, path: string) => invoke<ServerDir>("list_server_dir", { id, path }),
  serverFileInfo: (id: string, path: string) => invoke<ServerFileInfo>("server_file_info", { id, path }),
  serverText: (id: string, path: string) => invoke<TextPreview>("server_text", { id, path }),
  serverPreviewLink: (id: string, path: string) => invoke<string>("server_preview_link", { id, path }),
  /** Only a destination picked with pickDestination is accepted. */
  enqueueServerDownload: (req: ServerDownloadRequest) => invoke<Job>("enqueue_server_download", { req }),
  listTransfers: () => invoke<Job[]>("list_transfers"),
  cancelTransfer: (id: string) => invoke<void>("cancel_transfer", { id }),
  pauseTransfer: (id: string) => invoke<void>("pause_transfer", { id }),
  /** Continues a paused job or retries a failed one; finished items are skipped. */
  resumeTransfer: (id: string) => invoke<Job>("resume_transfer", { id }),
  clearTransfers: () => invoke<void>("clear_transfers"),
  /** Native file or folder dialog in Rust; returns a token, not paths. */
  pickUploadSources: (folder: boolean) => invoke<SourceSet | null>("pick_upload_sources", { folder }),
  /** `contents`: a single picked folder's files go straight into `prefix`, without the folder name. */
  planUpload: (token: string, accountId: string, bucket: string, prefix: string, contents = false) =>
    invoke<PlanSummary>("plan_upload", { token, accountId, bucket, prefix, contents }),
  planCopy: (req: CopyRequest) => invoke<PlanSummary>("plan_copy", { req }),
  /** Walks the server folders and checks the destination; nothing is copied until startPlan. */
  planServerUpload: (req: ServerUploadRequest) => invoke<PlanSummary>("plan_server_upload", { req }),
  /** Lists what would be deleted; nothing is deleted until startPlan. */
  planDelete: (accountId: string, bucket: string, basePrefix: string, selections: string[], label: string) =>
    invoke<PlanSummary>("plan_delete", { accountId, bucket, basePrefix, selections, label }),
  /** Lists the files an edit would change; nothing changes until startPlan. */
  planMetadata: (accountId: string, bucket: string, basePrefix: string, selections: string[], label: string, changes: MetaChanges) =>
    invoke<PlanSummary>("plan_metadata", { accountId, bucket, basePrefix, selections, label, changes }),
  /** Fails when the new name is taken. `key` is an object key or a folder prefix ending in "/". */
  planRename: (accountId: string, bucket: string, key: string, newName: string) =>
    invoke<PlanSummary>("plan_rename", { accountId, bucket, key, newName }),
  /** Starts a planned upload, copy or move; replace=false skips keys that already exist. */
  /** `verify`: list the destination afterwards and fail files that are missing or differ (migrations). */
  startPlan: (planId: string, replace: boolean, verify = false) =>
    invoke<Job>("start_plan", { planId, replace, verify }),
  discardPlan: (planId: string) => invoke<void>("discard_plan", { planId }),
  /** Cached for 10 minutes in Rust unless refresh is set. */
  getUsage: (id: string, refresh = false) => invoke<Usage>("get_usage", { id, refresh }),
  getMcpSettings: () => invoke<McpSettings>("get_mcp_settings"),
  setMcpEnabled: (enabled: boolean) => invoke<void>("set_mcp_enabled", { enabled }),
  /** Paths are decided in Rust; only the client id goes over. */
  listMcpClients: () => invoke<McpClient[]>("list_mcp_clients"),
  connectMcpClient: (id: string) => invoke<McpClient>("connect_mcp_client", { id }),
  disconnectMcpClient: (id: string) => invoke<McpClient>("disconnect_mcp_client", { id }),
};

export interface McpClient {
  id: string;
  name: string;
  /** "outdated" = set up with another copy of r2rack (moved or dev build). */
  state: "connected" | "outdated" | "available" | "missing" | "error";
  detail: string | null;
  configPath: string | null;
  restart: string;
}

/** Read-only MCP server (`r2rack mcp`). `command` is this executable's path. */
export interface McpSettings {
  enabled: boolean;
  command: string;
}

/** Tauri rejects with the serialized AppError (a string). */
export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
