// Saves today's GitHub release download counts into a history file, one entry per day.
// Run by .github/workflows/stats.yml; the file lives on the `stats` branch and is read by
// site/stats.html. Usage: node scripts/stats-snapshot.mjs <history.json>
// GitHub only reports running totals, so the page works out daily numbers from the differences.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) throw new Error("usage: stats-snapshot.mjs <history.json>");
const repo = process.env.GITHUB_REPOSITORY || "jutionck/r2rack";

// The installer kinds, matched on the end of the file name.
const KINDS = [
  ["macArm", "_aarch64.dmg"],
  ["macIntel", "_x64.dmg"],
  ["winExe", "-setup.exe"],
  ["winMsi", ".msi"],
  ["deb", ".deb"],
  ["rpm", ".rpm"],
  ["appImage", ".AppImage"],
];

const headers = { Accept: "application/vnd.github+json", "User-Agent": "r2rack-stats" };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function repoInfo() {
  const r = await fetch(`https://api.github.com/repos/${repo}`, { headers });
  if (!r.ok) throw new Error(`GitHub API ${r.status}: ${await r.text()}`);
  const j = await r.json();
  return { stars: j.stargazers_count, forks: j.forks_count, watchers: j.subscribers_count };
}

async function releases() {
  const all = [];
  for (let page = 1; ; page++) {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, { headers });
    if (!r.ok) throw new Error(`GitHub API ${r.status}: ${await r.text()}`);
    const batch = await r.json();
    all.push(...batch);
    if (batch.length < 100) return all.filter((x) => !x.draft);
  }
}

const entry = {
  date: new Date().toISOString().slice(0, 10),
  installers: Object.fromEntries(KINDS.map(([k]) => [k, 0])),
  macUpdates: 0,
  checks: 0,
  repo: await repoInfo(),
  versions: {},
};
for (const rel of await releases()) {
  const v = { installers: 0, macUpdates: 0, checks: 0, published: rel.published_at?.slice(0, 10) ?? null };
  for (const a of rel.assets) {
    const kind = KINDS.find(([, end]) => a.name.endsWith(end));
    if (kind) {
      entry.installers[kind[0]] += a.download_count;
      v.installers += a.download_count;
    } else if (a.name.endsWith(".app.tar.gz")) {
      v.macUpdates += a.download_count;
    } else if (a.name === "latest.json") {
      v.checks += a.download_count;
    }
  }
  entry.macUpdates += v.macUpdates;
  entry.checks += v.checks;
  entry.versions[rel.tag_name] = v;
}

const history = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { days: [] };
// One entry per day: a second run on the same day replaces it.
history.days = history.days.filter((d) => d.date !== entry.date);
history.days.push(entry);
history.days.sort((a, b) => a.date.localeCompare(b.date));
history.updatedAt = new Date().toISOString();
writeFileSync(file, JSON.stringify(history, null, 1) + "\n");
const total = Object.values(entry.installers).reduce((a, b) => a + b, 0);
console.log(`${entry.date}: ${total} installer downloads, ${entry.macUpdates} macOS updates, ${entry.checks} update checks, ${entry.repo.stars} stars`);
