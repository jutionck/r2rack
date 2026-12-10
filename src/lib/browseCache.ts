// In-memory cache for listings. Every R2 list call is a Class A operation, so we
// keep results for the app session and only re-list on explicit refresh.
// Module-level so it survives navigating away from the Browser page.
import type { BucketList, FolderEntry, ObjectEntry } from "./api";

export interface Listing {
  folders: FolderEntry[];
  objects: ObjectEntry[];
  nextToken: string | null;
}

export interface Location {
  accountId: string;
  bucket: string;
  prefix: string;
}

export const bucketCache = new Map<string, BucketList>();
export const listingCache = new Map<string, Listing>();

export const listingKey = (l: Location) => `${l.accountId}\u0000${l.bucket}\u0000${l.prefix}`;

/** Last opened location, restored when returning to the Browser page. */
export const session: { location: Location | null; expanded: Set<string> } = {
  location: null,
  expanded: new Set(),
};

export function forgetAccount(accountId: string) {
  bucketCache.delete(accountId);
  for (const k of listingCache.keys()) {
    if (k.startsWith(`${accountId}\u0000`)) listingCache.delete(k);
  }
  session.expanded.delete(accountId);
  if (session.location?.accountId === accountId) session.location = null;
}

export interface ServerLocation {
  serverId: string;
  /** Absolute folder path; "" = the server's start folder. */
  path: string;
}

/** Last opened server folder (only one of this and `session.location` is set). */
export const serverSession: { location: ServerLocation | null } = { location: null };
