// Public project links shown on the About page.
import { useEffect, useState } from "react";

export const REPO = "jutionck/r2rack";
export const REPO_URL = `https://github.com/${REPO}`;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const DEVELOPER = { name: "Jution Candra Kirana", handle: "jutionck", url: "https://github.com/jutionck" };
export const TRAKTEER_URL = "https://trakteer.id/jutionck";

export type RepoStats = { stars: number; forks: number };

const CACHE_KEY = "r2rack-repo-stats";
const TTL_MS = 60 * 60 * 1000; // GitHub allows 60 unauthenticated calls/hour; one per hour is plenty

/** Stars and forks from the public GitHub API, cached for an hour. null while the repo is private or unreachable. */
export function useRepoStats(): RepoStats | null {
  const [stats, setStats] = useState<RepoStats | null>(() => readCache()?.stats ?? null);

  useEffect(() => {
    const cached = readCache();
    if (cached && Date.now() - cached.at < TTL_MS) return;
    const ctrl = new AbortController();
    fetch(`https://api.github.com/repos/${REPO}`, {
      signal: ctrl.signal,
      headers: { Accept: "application/vnd.github+json" },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const next = d ? { stars: d.stargazers_count as number, forks: d.forks_count as number } : null;
        localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), stats: next }));
        setStats(next);
      })
      .catch(() => {}); // offline: keep whatever was cached
    return () => ctrl.abort();
  }, []);

  return stats;
}

function readCache(): { at: number; stats: RepoStats | null } | null {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
  } catch {
    return null;
  }
}
