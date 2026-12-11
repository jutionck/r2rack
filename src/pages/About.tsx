import { Suspense, lazy, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, Coffee, GitFork, RefreshCw, Star } from "lucide-react";
import McpCard from "../components/McpCard";
import PageHeader from "../components/PageHeader";
import { Mark } from "../components/Sidebar";
import { Button, cx, pageWidth } from "../components/ui";
import { DEVELOPER, ISSUES_URL, REPO, REPO_URL, TRAKTEER_URL, useRepoStats } from "../lib/project";
import { checkForUpdates, installUpdate, useUpdate } from "../lib/updates";

// The markdown renderer is large; load it only when the notes are opened.
const WhatsNew = lazy(() => import("../components/WhatsNew"));

const n = (v: number) => v.toLocaleString("en-US");

export default function About() {
  const [version, setVersion] = useState("");
  const stats = useRepoStats();
  const update = useUpdate();
  const [notes, setNotes] = useState(false);

  useEffect(() => {
    getVersion().then(setVersion, () => {});
  }, []);

  return (
    <>
      <PageHeader title="About" />
      <section className={cx(pageWidth, "grid items-start gap-4 p-8 lg:grid-cols-[minmax(0,1fr)_320px]")}>
        <div className="min-w-0 space-y-4">
          {/* The app */}
          <div className="card p-6">
            <div className="flex items-center gap-4">
              <Mark size={40} />
              <div>
                <h2 className="text-lg font-medium">r2rack</h2>
                <p className="font-mono text-xs text-fg-3">
                  {version && `Version ${version} · `}MIT license
                  {version && (
                    <>
                      {" · "}
                      <button onClick={() => setNotes(true)} className="font-sans font-medium text-brand-ink hover:underline">
                        What's new
                      </button>
                    </>
                  )}
                </p>
              </div>
            </div>
            <p className="mt-4 max-w-xl text-sm text-fg-2">
              An open-source desktop app for managing many Cloudflare R2 accounts with API tokens. Credentials are
              stored in this device's keychain, and files download directly from R2.
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
              <p
                className={cx("min-w-0 text-sm", update.status === "error" ? "text-danger-ink" : "text-fg-2")}
                role="status"
              >
                {update.status === "available"
                  ? `Version ${update.version} is available`
                  : update.status === "installing"
                    ? `Installing version ${update.version}. The app restarts when it's done`
                    : update.status === "current"
                      ? "r2rack is up to date"
                      : update.status === "error"
                        ? update.error
                        : "Updates are downloaded from GitHub Releases and checked against the project's signing key"}
              </p>
              {update.status === "available" ? (
                <Button onClick={installUpdate}>
                  Install and restart
                </Button>
              ) : (
                <Button
                  icon={<RefreshCw size={16} />}
                  loading={update.status === "checking" || update.status === "installing"}
                  onClick={() => checkForUpdates()}
                >
                  Check for updates
                </Button>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-lg bg-raised px-4 py-3 ring-1 ring-line">
              <div className="flex min-w-0 items-center gap-3">
                <GitHubMark />
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm">{REPO}</p>
                  {stats && (
                    <p className="mt-0.5 flex items-center gap-3 text-xs text-fg-2 tabular-nums">
                      <span className="flex items-center gap-1" title="Star">
                        <Star size={14} className="text-fg-3" />
                        {n(stats.stars)} stars
                      </span>
                      <span className="flex items-center gap-1" title="Fork">
                        <GitFork size={14} className="text-fg-3" />
                        {n(stats.forks)} forks
                      </span>
                    </p>
                  )}
                </div>
              </div>
              <Button icon={<ArrowUpRight size={16} />} onClick={() => openUrl(REPO_URL)}>
                Open on GitHub
              </Button>
            </div>

            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-4 text-xs text-fg-3">
              <button className="flex items-center gap-1 hover:text-fg" onClick={() => openUrl(ISSUES_URL)}>
                Report an issue
                <ArrowUpRight size={14} />
              </button>
              <span>Built with Tauri, React and Rust</span>
              <span>Not affiliated with Cloudflare</span>
            </div>
          </div>
          <McpCard />
        </div>

        <div className="space-y-4">
          {/* Developer */}
          <div className="card p-5">
            <p className="text-xs text-fg-3">Developer</p>
            <p className="mt-2 text-base font-medium">{DEVELOPER.name}</p>
            <button
              className="mt-0.5 flex items-center gap-1 font-mono text-xs text-fg-2 hover:text-fg"
              onClick={() => openUrl(DEVELOPER.url)}
            >
              github.com/{DEVELOPER.handle}
              <ArrowUpRight size={14} />
            </button>
          </div>

          {/* Support */}
          <div className="card p-5">
            <p className="text-xs text-fg-3">Support development</p>
            <p className="mt-2 text-sm text-fg-2">
              r2rack is free and open source. If it helps your work, you can buy the developer a coffee on
              Trakteer.
            </p>
            <Button
              variant="primary"
              className="mt-4 lg:w-full"
              icon={<Coffee size={16} />}
              onClick={() => openUrl(TRAKTEER_URL)}
            >
              Support on Trakteer
            </Button>
          </div>
        </div>
      </section>
      {notes && version && (
        <Suspense fallback={null}>
          <WhatsNew version={version} onClose={() => setNotes(false)} />
        </Suspense>
      )}
    </>
  );
}

/** GitHub's mark (lucide ships no brand icons). Monochrome, follows the text color. */
function GitHubMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 16 16" fill="currentColor" aria-hidden className="shrink-0">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}
