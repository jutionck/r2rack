// Release notes from GitHub, so the app shows the same text as the release page.
import { REPO } from "./project";

const cache = new Map<string, string>();

/**
 * Parts that only make sense on the release page: the "Download" and "First launch"
 * sections, and a paragraph starting with "**Updating:**" (how to get this version).
 */
const PAGE_ONLY = /^(download|first launch)$/i;

/** Markdown notes for `version` (without the "v"), minus the page-only sections. */
export async function releaseNotes(version: string): Promise<string> {
  const hit = cache.get(version);
  if (hit !== undefined) return hit;
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/v${version}`, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(res.status === 404 ? "No release notes for this version" : "Can't load the release notes");
  const body: string = (await res.json()).body ?? "";
  const notes = stripSections(body).trim();
  cache.set(version, notes);
  return notes;
}

function stripSections(md: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of md.split(/\r?\n/)) {
    const h = /^##\s+(.*)$/.exec(line);
    if (h) skipping = PAGE_ONLY.test(h[1].trim());
    if (!skipping && !line.startsWith("**Updating:**")) out.push(line);
  }
  return out.join("\n");
}

const SEEN_KEY = "r2rack-last-version";

/**
 * The version the app ran as last time, then records `current`. Returns the previous
 * version only when it differs, i.e. right after an update.
 */
export function previousVersion(current: string): string | null {
  const prev = localStorage.getItem(SEEN_KEY);
  localStorage.setItem(SEEN_KEY, current);
  return prev && prev !== current ? prev : null;
}

export const releaseUrl = (version: string) => `https://github.com/${REPO}/releases/tag/v${version}`;
