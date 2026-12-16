// Renders the website's docs pages from Markdown in docs/, so each guide lives in one place:
// docs/GUIDE.md → site/docs.html, docs/MCP.md → site/mcp.html.
// Run after editing a guide: `pnpm site:docs`.
import { readFileSync, writeFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const root = new URL("../", import.meta.url);

// Every docs page, in the order of the switcher above the contents list.
const pages = [
  {
    src: "docs/GUIDE.md",
    out: "docs",
    label: "Get started",
    eyebrow: "Docs · Get started",
    title: "r2rack · Get started",
    description: "Install r2rack, create an R2 API token and add your Cloudflare R2 accounts. Optional usage analytics and SSH servers.",
    ogTitle: "Get started with r2rack",
    ogDescription: "Install the app, pick the right R2 API token and add your accounts in a few minutes.",
  },
  {
    src: "docs/MCP.md",
    out: "mcp",
    label: "AI assistants (MCP)",
    eyebrow: "Docs · MCP",
    title: "r2rack · MCP guide for AI assistants",
    description: "Let Claude, Codex, Cursor and other MCP clients read your Cloudflare R2 accounts through r2rack. Read-only, opt-in, one-click setup.",
    ogTitle: "r2rack for AI assistants (MCP)",
    ogDescription: "Read-only MCP server for your Cloudflare R2 accounts. Works with Claude, Codex, Cursor and more.",
  },
  {
    src: "docs/DOWNLOAD.md",
    out: "download-r2-bucket",
    label: "Download a bucket",
    eyebrow: "Docs · Download",
    title: "Download a whole Cloudflare R2 bucket or folder · r2rack",
    description: "Download a whole Cloudflare R2 bucket, folder or selection at once, as a folder that stays in sync or as one ZIP. What it costs and how big downloads resume.",
    ogTitle: "Download a whole R2 bucket or folder",
    ogDescription: "The Cloudflare dashboard downloads one file at a time. r2rack downloads a whole bucket, as a folder or one ZIP.",
  },
  {
    src: "docs/MIGRATE.md",
    out: "migrate-to-r2",
    label: "Migrate to R2",
    eyebrow: "Docs · Migrate",
    title: "Migrate to Cloudflare R2 from S3, a folder or a server · r2rack",
    description: "Copy into Cloudflare R2 from Amazon S3, MinIO, Wasabi, Backblaze B2, another R2 bucket, a folder or an SSH server, with the cost estimated first and every file checked after.",
    ogTitle: "Migrate to Cloudflare R2",
    ogDescription: "From S3, another R2 account, a folder or a server, with the billed requests estimated first and every file checked after.",
  },
  {
    src: "docs/COMPARE.md",
    out: "compare",
    label: "Compare tools",
    eyebrow: "Docs · Compare",
    title: "r2rack, rclone and Cyberduck for Cloudflare R2 · r2rack",
    description: "How r2rack, rclone and Cyberduck compare for Cloudflare R2: what each is built for, several accounts, costs, mounting and automation, and when to use which.",
    ogTitle: "r2rack, rclone and Cyberduck for Cloudflare R2",
    ogDescription: "What each tool is built for, and when to use which.",
  },
];

for (const p of pages) {
let md = readFileSync(new URL(p.src, root), "utf8");

// The page has its own title block, and doesn't need to link to itself.
const title = md.match(/^# (.+)$/m)[1];
md = md.replace(/^# .+\n+/m, "").replace(/^Also on the website:.*\n+/m, "");
const [intro, ...rest] = md.split(/\n(?=## )/);
const body = rest.join("\n");

const slug = (t) =>
  t
    .toLowerCase()
    .replace(/^\d+\.\s*/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
const text = (children) => [children].flat().map((c) => (typeof c === "string" ? c : text(c?.props?.children ?? ""))).join("");
const toc = [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

// Relative links to repo files point at GitHub.
const repo = "https://github.com/jutionck/r2rack/blob/main/";
const components = {
  h2: ({ children }) => h("h2", { id: slug(text(children)) }, children),
  // GitHub keeps a heading's number in its anchor (#1-install), the site drops it (#install).
  a: ({ href, children }) =>
    h("a", { href: href.startsWith("#") ? "#" + href.slice(1).replace(/^\d+-/, "") : /^[a-z]+:/.test(href) ? href : repo + href }, children),
};
const render = (src) => renderToStaticMarkup(h(Markdown, { remarkPlugins: [remarkGfm], components }, src));

const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${p.title}</title>
  <meta name="description" content="${p.description}">
  <meta property="og:title" content="${p.ogTitle}">
  <meta property="og:description" content="${p.ogDescription}">
  <meta property="og:url" content="https://r2rack.jutionck.com/${p.out}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="r2rack">
  <meta property="og:image" content="https://r2rack.jutionck.com/img/browser-dark.png">
  <meta property="og:image:width" content="2560">
  <meta property="og:image:height" content="1600">
  <meta property="og:image:alt" content="r2rack browsing a bucket with folders, files and an image preview">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="theme-color" content="#000000">
  <link rel="icon" href="icon.svg" type="image/svg+xml">
  <link rel="canonical" href="https://r2rack.jutionck.com/${p.out}">
  <link rel="stylesheet" href="home.css">
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <!-- Generated from ${p.src} by scripts/site-docs.mjs. Edit the Markdown, then run pnpm site:docs. -->
  <nav class="glass">
    <div class="wide">
      <a class="logo" href="./" aria-label="r2rack home"><svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><rect width="22" height="22" rx="6" fill="#f6821f"/><rect x="5.5" y="6.5" width="11" height="3" rx="1" fill="#141415"/><rect x="5.5" y="12.5" width="11" height="3" rx="1" fill="#141415" opacity=".55"/></svg>r2rack</a>
      <div class="links" id="site-links">
        <a href="./#features">Features</a>
        <a href="./#migrate">Migrate</a>
        <a href="./#ai">AI assistants</a>
        <a href="./#private">Privacy</a>
        <a href="docs" aria-current="page">Docs</a>
        <a href="https://github.com/jutionck/r2rack">GitHub</a>
        <a class="pill menu-dl" href="./#download">Download</a>
      </div>
      <a class="pill sm" href="./#download">Download</a>
      <button class="menu-btn" type="button" aria-label="Menu" aria-expanded="false" aria-controls="site-links"><i></i></button>
    </div>
  </nav>

  <main id="main">
    <header class="dark doc-hero">
      <div class="wrap center">
        <p class="eyebrow accent">${p.eyebrow}</p>
        <h1>${title}</h1>
        ${render(intro).replace("<p>", '<p class="lead">')}
      </div>
    </header>

    <div class="light">
      <div class="wide doc">
        <aside class="toc">
          <div class="pages" role="navigation" aria-label="Docs">
            <p>Docs</p>
${pages.map((q) => `            <a href="${q.out}"${q === p ? ' aria-current="page"' : ""}>${q.label}</a>`).join("\n")}
          </div>
          <div class="contents">
            <p>On this page</p>
${toc.map((t) => `            <a href="#${slug(t)}">${t.replace(/^\d+\.\s*/, "")}</a>`).join("\n")}
          </div>
        </aside>
        <article class="prose">
          ${render(body)}
        </article>
      </div>
    </div>
  </main>

  <footer>
    <div class="wide">
      <span>r2rack is not affiliated with Cloudflare. It's for people who manage several R2 accounts, such as personal, work and client accounts.</span>
      <span>MIT license · <a href="https://github.com/jutionck/r2rack/blob/main/${p.src}">Edit this page on GitHub</a></span>
    </div>
  </footer>

  <script>
    // Navbar: flat over the dark hero at the top, a floating glass pill once the page scrolls.
    (() => {
      const nav = document.querySelector("nav.glass");
      const set = () => nav.classList.toggle("floating", scrollY > 8);
      addEventListener("scroll", set, { passive: true });
      set();
    })();
  </script>
  <script>
    // Copy buttons on code examples, and click-to-copy on paths in tables.
    (() => {
      const copy = async (text, el, done) => {
        try { await navigator.clipboard.writeText(text); } catch { return; }
        const old = el.textContent;
        el.classList.add("done");
        if (done) el.textContent = done;
        setTimeout(() => { el.classList.remove("done"); if (done) el.textContent = old; }, 1500);
      };
      document.querySelectorAll(".prose pre").forEach((pre) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "copy";
        b.textContent = "Copy";
        b.setAttribute("aria-label", "Copy code");
        b.addEventListener("click", () => copy(pre.querySelector("code")?.innerText.trimEnd() ?? pre.innerText, b, "Copied"));
        // Wrap it so the button stays put when the code scrolls sideways.
        const box = document.createElement("div");
        box.className = "codeblock";
        pre.before(box);
        box.append(pre, b);
      });
      // Code and tables that scroll sideways (long lines, phones) get a tab stop so the keyboard can scroll them.
      const tabbable = () => document.querySelectorAll(".prose pre, .prose table").forEach((el, i) => {
        const scrolls = el.scrollWidth > el.clientWidth + 1;
        el.toggleAttribute("data-scroll", scrolls);
        // Named after the section it's in, numbered so every region's name is unique.
        const section = [...document.querySelectorAll(".prose h2")].filter((h2) => h2.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).pop()?.textContent ?? "Guide";
        if (scrolls) { el.tabIndex = 0; el.setAttribute("role", "region"); el.setAttribute("aria-label", (el.tagName === "PRE" ? "Code " : "Table ") + (i + 1) + ", " + section); }
        else { el.removeAttribute("tabindex"); el.removeAttribute("role"); el.removeAttribute("aria-label"); }
      });
      tabbable();
      addEventListener("resize", () => { clearTimeout(tabbable.t); tabbable.t = setTimeout(tabbable, 200); });
      document.querySelectorAll(".prose td code").forEach((c) => {
        if (!c.textContent.includes("/") && !c.textContent.endsWith(".exe")) return;
        c.classList.add("copyable");
        c.title = "Click to copy";
        c.tabIndex = 0;
        c.setAttribute("role", "button");
        const go = () => copy(c.textContent, c);
        c.addEventListener("click", go);
        c.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go()));
      });
    })();

    // Mark the section being read in the contents list.
    (() => {
      const links = new Map([...document.querySelectorAll(".toc .contents a")].map((a) => [a.hash.slice(1), a]));
      const seen = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) {
          links.forEach((a) => a.classList.remove("on"));
          links.get(e.target.id)?.classList.add("on");
        }
      }, { rootMargin: "-80px 0px -70% 0px" });
      document.querySelectorAll(".prose h2[id]").forEach((h) => seen.observe(h));
    })();
  </script>
  <script>
    // Phone menu: the links open as a full-screen list under the bar.
    (() => {
      const nav = document.querySelector("nav"), btn = nav.querySelector(".menu-btn");
      const set = (open) => {
        nav.classList.toggle("open", open);
        btn.setAttribute("aria-expanded", open);
        btn.setAttribute("aria-label", open ? "Close menu" : "Menu");
        document.body.style.overflow = open ? "hidden" : "";
      };
      btn.addEventListener("click", () => set(!nav.classList.contains("open")));
      nav.querySelectorAll(".links a").forEach((a) => a.addEventListener("click", () => set(false)));
      addEventListener("keydown", (e) => e.key === "Escape" && nav.classList.contains("open") && (set(false), btn.focus()));
      matchMedia("(min-width: 761px)").addEventListener("change", (e) => e.matches && set(false));
    })();
  </script>
</body>
</html>
`;
writeFileSync(new URL(`site/${p.out}.html`, root), page);
console.log(`wrote site/${p.out}.html`);
}
