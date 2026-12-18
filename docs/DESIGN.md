# r2rack design system

The source of truth for how r2rack looks and reads. Tokens live in `src/index.css` (`@theme`); primitives live in `src/components/ui.tsx`. If a screen needs something not covered here, add it here first, then build it.

- [Direction](#direction)
- Foundations: [Color](#color) · [Type](#type) · [Spacing and size](#spacing-and-size) · [Radius](#radius) · [Icons](#icons) · [Elevation](#elevation) · [Motion](#motion) · [Layers](#layers-z-index)
- App: [Native behavior](#native-behavior) · [Platforms](#platforms) · [Themes](#themes) · [Layout and responsiveness](#layout-and-responsiveness) · [Components](#components) · [Connection status](#connection-status)
- Writing: [Copy](#copy-english)
- [Checklist for new UI](#checklist-for-new-ui)
- [Website](#website)

## Direction

| | |
|---|---|
| **Product** | A desktop tool for people who run several Cloudflare R2 accounts: browse, download and move files without logging in to the dashboard |
| **Character** | Calm, exact, utilitarian |
| **World** | A tidy storage room with labelled shelves. Graphite neutrals, Cloudflare orange as the one accent. The logo mark is two shelves on an orange tile |
| **Feel** | A native desktop app, not a web page: dark graphite sidebar, toolbar level with the title bar, compact controls, no web affordances (see [Native behavior](#native-behavior)) |
| **Moments** | Transfer progress and the usage meters on the Dashboard. Everything else stays quiet |
| **Signature** | The **account color dot**. Every account has a color, and its dot appears wherever the account does: Dashboard cards, the Browser tree, the breadcrumb, Transfers rows and the account list |

## Color

Use the semantic tokens below as Tailwind classes (`bg-surface`, `text-fg-2`, `border-line` and so on). Don't use raw palette classes like `neutral-500`, `red-50` or `orange-100` in components.

### Neutrals (graphite)

Two themes share the same roles. Light values live in `@theme`, and dark overrides live in `:root[data-theme="dark"]`. Components never branch on the theme.

| Token | Light | Dark | Use |
|---|---|---|---|
| `canvas` | `#f2f2f3` | `#141415` | Page background, page toolbar |
| `surface` | `#ffffff` | `#19191b` | Cards, list bodies, panels, modal, the text on a primary button |
| `sunken` | `#ebebed` | `#111112` | Browser tree pane, preview wells |
| `raised` | `#f4f4f5` | `#232325` | Hover on surfaces, progress track |
| `line` | 9% black | 8% white | Hairlines: dividers, card rings |
| `line-strong` | 16% black | 14% white | Input and secondary button borders, dashed empty states |
| `fg` | `#171717` | `#ededed` | Primary text, primary button fill |
| `fg-2` | `#525252` | `#a1a1a6` | Secondary text, values |
| `fg-3` | `#6b6b70` | `#85858b` | Muted text, meta, icons (4.5:1 on canvas in both themes) |

There are only three text roles. Don't add a fourth gray.

### Shell (sidebar)

The sidebar is dark in **both** themes. It is the frame of the window, and it keeps the light theme from reading as a blank white page.

| Token | Light theme | Dark theme | Use |
|---|---|---|---|
| `shell` | `#141415` | `#0e0e0f` | Sidebar background (one step below the dark canvas) |
| `shell-raised` | `#232325` | `#232325` | Active nav item, active theme segment |
| `shell-line` | 8% white | 8% white | Sidebar footer divider |
| `shell-fg`, `shell-fg-2`, `shell-fg-3` | `#ededed`, `#a1a1a6`, `#85858b` | same | Sidebar text roles |

Use `shell-*` only inside `Sidebar`.

### Accent

| Token | Value | Use |
|---|---|---|
| `brand` | `#f6821f` | Fills **without text**: progress bars, the "busy" status dot |
| `brand-ink` | `#c2560e` light / `#ff9a47` dark | Orange as text or links, the focus ring, the active-transfer figure |
| `brand-soft` | `#fef3ea` light / `#2a1d12` dark | Selected or checked rows, the "unstable connection" banner |

- White text on `brand` fails contrast at 2.6:1. Never do it.
- The accent covers only a small part of each screen: the logo tile, the active nav icon, selection, progress and one key figure.
- The primary button is **`fg` with `surface` text**: near-black on light, off-white on dark. It is never orange.

### Semantic

| Token | Use |
|---|---|
| `ok`, `ok-ink`, `ok-soft` | Success: connection OK, transfer done, "saved" |
| `danger`, `danger-ink`, `danger-soft` | Errors, destructive buttons, offline |

Use `*-soft` for the background, `*-ink` for text on it, and the plain token for dots and bars.

### States

| State | Treatment |
|---|---|
| Hover (rows, ghost controls) | `bg-raised` |
| Current location, sidebar | `bg-shell-raised` + inset top highlight + `font-medium`; the icon turns `brand` |
| Current location, tree bucket | `bg-surface` + `ring-1 ring-line` + `font-medium` |
| Selected items (checked rows, the file open in the panel) | `bg-brand-soft` |
| Keyboard focus | 2px `brand-ink` outline, offset 2 (global rule in `index.css`) |
| Disabled | `opacity-50`, no pointer events |

## Type

**Families:** the system UI font (SF Pro on macOS, Segoe UI Variable on Windows, the desktop's own font on Linux), so the app feels native; see [Platforms](#platforms). Use the system mono (`font-mono`) for IDs, keys, ETags, paths and counts.

**Scale** (`@theme` overrides Tailwind's defaults):

| Class | Size / line | Use |
|---|---|---|
| `text-xs` | 12 / 16 | Meta, captions, hints, counts, status |
| `text-sm` | 13 / 20 | Body, rows, controls (the default) |
| `text-base` | 14 / 20 | Panel and card titles, list item names |
| `text-lg` | 20 / 28 | Large headings (reserved) |
| `text-figure` | 28 / 1 | Stat figures on the Dashboard |

The page title is `text-base font-semibold` in the 52px toolbar, like a native window title.

**Weights:**
- 400 by default
- 500 (`font-medium`) for titles, the active nav item and button labels
- 600 only for page toolbar titles, the wordmark and avatar initials

**Rules:**
- Sentence case everywhere: no uppercase labels and no wide tracking.
- `tabular-nums` on every figure (sizes, counts, dates, speeds).
- Format numbers with `toLocaleString("en-US")` and `formatBytes` / `formatDate` from `src/lib/format.ts`.
- Long unbreakable names such as UUID keys use `[overflow-wrap:anywhere]`, never `break-all` on prose.

## Spacing and size

Everything sits on a 4px grid. Arbitrary values (`mt-[13px]`, `text-[11px]`) aren't allowed.

| Element | Value |
|---|---|
| App sidebar | 240px (`w-60`); top row 52px (holds the macOS traffic lights) |
| Page toolbar (`PageHeader`) | 52px (`h-13`), `px-6`, title and actions only, no tagline |
| Browser tree pane | 224px, 256px at `xl` |
| File panel | 320px, 384px at `xl` |
| Browser list toolbar | 48px |
| Page content | `pageWidth` from `ui.tsx` (`w-full max-w-6xl`, left-aligned) + `p-8` on every page except the Browser; Dashboard sections `space-y-8`, other pages `space-y-4` |
| Forms inside a full-width card | `max-w-2xl`, so fields keep a readable width |
| Progress bars in transfer items | `max-w-md` (448px), in Transfers rows and the Migrate job card |
| Nav and tree rows | 32px (`h-8`) |
| Buttons, inputs, select options | `h-control`: 28px on macOS, 32px on Windows and Linux (see [Platforms](#platforms)). Never `h-7` for a control |
| Small buttons | 24px (`h-6`) |
| List rows | 32px (`ROW_HEIGHT`) |
| Cards | `p-5`; list items `px-5 py-4` |
| Modal | header 56px, footer 64px, body `px-6 py-5` |

Spacing inside a group is smaller than spacing between groups. For example, a label sits 4px above its input, and fields sit 16px apart.

## Radius

| Element | Radius |
|---|---|
| Buttons, inputs, nav and tree rows, keycaps | `rounded-md` (6) |
| Menu items, notices, avatars | `rounded-lg` (8) |
| Cards, lists, menus, preview wells | `rounded-xl` (12) |
| Modal | `rounded-2xl` (16) |
| Dots | `rounded-full` |

Nested radius: inner = outer − padding, never below 4. A `rounded-xl` menu with `p-1` holds `rounded-lg` items.

These are the macOS and Linux values. Windows maps the same classes to 4 (`md`, `lg`) and 8 (`xl`, `2xl`); see [Platforms](#platforms). Always use the classes, never a pixel radius.

## Icons

- Use lucide only. The stroke is **1.5** everywhere, set globally on `.lucide`; don't pass `strokeWidth`.
- Sizes:
  - **16** by default
  - **14** inside `text-xs` contexts and small buttons
  - **12** only for the check mark inside a color swatch, which also has a heavier stroke so it stays visible
- Icons take a text color, usually `text-fg-3`. They never get their own hue. The one exception: the folder icon uses a `fill-neutral-200` body so folders and files read apart at a glance.
- Every icon-only button has `aria-label` and `title`. `IconButton` handles both.
- No emoji in the UI. Don't use the `✕` character as an icon; use `<X />`.

## Elevation

- Grouped surfaces use the `card` utility: `surface` plus a 1px `line` ring and **no shadow**, like a System Settings group. On hover a card's ring steps to `line-strong`; it never lifts.
- Shadows are only for things that float above the window content: `shadow-[0_8px_24px_rgba(0,0,0,0.08–0.12)]` for menus, the modal and the file drawer.
- No colored shadows, glows or gradients.

## Motion

- One curve: `ease-out` = `cubic-bezier(0.22, 1, 0.36, 1)`.
- Durations:

  | Duration | Use |
  |---|---|
  | 150ms | Hover and press |
  | 160ms | `animate-fade`, the page and panel fade |
  | 240ms | `animate-enter`, the menu or modal rise of 8px |
  | 300ms | Progress bar updates |

- Animate only color, opacity and transform. Name the properties (`transition-colors`, `transition-[transform,opacity]`); never use `transition-all`.
- Progress bars animate `transform: scaleX()` (`ProgressBar`), never `width`.
- Looping motion only for real live work: `animate-spin` on loaders, `animate-sweep` on the indeterminate bar while a job lists files.
- No `animate-pulse` and no hover scaling. A press is `active:scale-[0.98]`.

## Layers (z-index)

| Layer | z | Example |
|---|---|---|
| Content | auto | Lists, cards |
| Drop overlay | 20 | "Drop to upload" over the file list |
| Drawer | 30 | File panel floating over the list below 1280px |
| Menu backdrop (click-outside catcher) | 40 | Upload and Download menus |
| Menu / popover | 50 | Upload and Download menus |
| Modal (backdrop + dialog) | 50 | Account form, destination picker, conflict confirmation |

Anything that opens from a toolbar must sit above the drawer.

Dialogs and full-window overlays render through `createPortal(…, document.body)`, so they cover the whole window (sidebar included) and never get clipped by the page area.

## Native behavior

r2rack should feel like a desktop app. These rules are enforced globally in `src/index.css` and `src/lib/native.ts`.

- **Title bar (macOS):** `tauri.macos.conf.json` sets `titleBarStyle: "Overlay"` with a hidden title and traffic lights at (18, 20). The sidebar's top row and every `PageHeader` carry `data-tauri-drag-region`, so the window drags from there (needs the `core:window:allow-start-dragging` permission). Windows and Linux keep their native title bar.
- **Cursor:** the default arrow on buttons, links and menu items, never the hand.
- **Scrolling and dragging:** no rubber-band scrolling (`overscroll-behavior: none`), and no dragging images or links out of the window.
- **Text selection** is off by default. Opt in with `select-text` for keys, ETags, previews and inputs.
- **Release builds only:** no browser context menu (except in inputs and `.select-text` content), and Cmd/Ctrl+R and F5 do nothing.
- **No web-style taglines or hero copy on pages.** Explanations belong where they are needed: empty states, hints, the Accounts security note.

### Right-click menus

Right-click menus are native (`Menu` from `@tauri-apps/api/menu`), never drawn by the webview.

| Target | Items |
|---|---|
| A file | Show details, Download…, Copy download link (1 hour / 1 day / 7 days), Copy path, then Copy to…, Move to…, Rename…, Delete… |
| A folder | Open, Download to folder…, Download as ZIP…, Copy path, then Copy to…, Move to…, Rename…, Delete… |
| A checked row | Acts on the whole selection (download, copy, move, `Delete N items…`). An unchecked row replaces the selection |
| Empty area | Upload files…, Upload folder…, Select all, Reload |

Copy actions write through the clipboard plugin and confirm with a notice (`Link copied, works for 1 day`).

## Platforms

One design that follows each system's habits, not three designs. `src/lib/native.ts` detects the system from the user agent and sets `<html data-platform="macos|windows|linux">` before the first render; `src/index.css` overrides tokens per platform. The layout, the colors, the dark sidebar and the orange accent are the same everywhere.

| | macOS | Windows | Linux |
|---|---|---|---|
| UI font | SF Pro (system) | Segoe UI Variable Text, then Segoe UI | The desktop's font (`system-ui`), then Cantarell, Noto Sans, Ubuntu |
| Mono font | SF Mono | Cascadia Mono, then Consolas | The desktop's mono, then DejaVu Sans Mono |
| Control height (`h-control`) | 28 | 32 | 32 |
| Radius `md` / `lg` / `xl` / `2xl` | 6 / 8 / 12 / 16 | 4 / 4 / 8 / 8 | 6 / 8 / 12 / 16 |
| Scrollbars | System overlay | Thin, themed (`scrollbar-width: thin`) | System |
| Dialog buttons | Cancel, then the main action | The main action, then Cancel | Cancel, then the main action |
| Title bar | Overlay with traffic lights | System | System |
| Window material | Vibrancy (dark HUD material) behind the sidebar | Dark Mica behind the sidebar on Windows 11; none on Windows 10 | None |

**Rules:**
- Looks change through tokens only. A component never checks the platform to pick a class; if a system needs a different value, add or override a token in the platform block of `src/index.css`.
- Behavior that differs (button order, and later shortcut labels) lives in one primitive, not in each screen. Dialog buttons go inside `DialogActions`, written Cancel first and the main action last; it flips them on Windows, so the tab order matches what is shown.
- `isMac` is the real system and only decides window chrome. `platform` is the look, and in development it can be overridden to preview another system: run `localStorage.setItem("r2rack-platform", "windows")` in the dev tools and reload (`removeItem` to undo). Release builds ignore it.
- **Window material:** where the system can draw a backdrop behind the window, only the sidebar shows it. The window is transparent (`tauri.macos.conf.json`, `tauri.windows.conf.json`), `initMaterial` in `native.ts` sets `<html data-material="vibrancy|mica">` once the backdrop is really there, and then the body stops painting and `--color-shell-fill` (the sidebar's background, `bg-shell-fill`) becomes a 62% tint of `shell`. Both materials are the dark ones, in the light theme too, so sidebar text keeps its contrast. `main` paints `canvas` itself; a new full-window surface outside `main` must paint its own background. Without `data-material` (Windows 10, Linux, a browser mock) everything is solid as before. Use `bg-shell-fill` only for the sidebar's background; `shell` stays the solid color.
- Fonts can only be checked on the real system: a preview on another one falls back to its own font.

## Themes

- The theme preference is **Match system** (default), **Light** or **Dark**, switched under **Appearance** in the sidebar footer.
- It is stored in `localStorage` (`r2rack-theme`) and applied before the first render by `src/lib/theme.ts` as `<html data-theme>`.
- Add a color only as a token that has both a light and a dark value.

## Layout and responsiveness

- The shell has three parts: the sidebar, then a main column with `NetworkBanner` on top, then the page.
- Pages scroll inside the main column; the Browser fills it (`h-full`).
- A dialog form that scrolls (the account form at 1280×800) scrolls its test result or error into view when it arrives, so a click on Test connection or Save always shows its answer.
- The Browser list is a **container** (`@container`), so it adapts to its own width, not the window's:

  | Container width | Layout |
  |---|---|
  | < 512px (`@lg`) | The toolbar wraps to two rows (path, then filter and actions); the Modified column hides |
  | ≥ 672px (`@2xl`) | The Download button shows its text label (narrower: icon + selection count) |
  | ≥ 768px (`@3xl`) | The breadcrumb shows the account name and dot |

- Paths deeper than 3 folders collapse to `bucket › … › parent › current`.
- Below 1280px (`xl`) the file panel floats over the list as a drawer. From 1280px it sits beside the list.
- The minimum window size is 900×560 (`tauri.conf.json`). Check new screens at 900, 1000 and 1440 wide.

## Components

### Primitives (`src/components/ui.tsx`)

| Component | Notes |
|---|---|
| `Button` | Variants `primary` (near-black, the main action, one per view), `secondary` (default), `ghost` (tertiary, in-row actions), `danger` (confirming a delete only). Sizes `md` (`h-control`) and `sm` (24). `loading` swaps the icon for a spinner and disables the button |
| `IconButton` | Icon-only, `h-control` square or 24. Always pass `label` |
| `DialogActions` | The row of buttons that closes a dialog. Children in the order Cancel, optional second choice, main action; shown reversed on Windows (see [Platforms](#platforms)) |
| `AccountDot` | The signature. 8px dot with an inset hairline so light colors stay visible. Use it inline: tree, breadcrumb, Transfers rows |
| `AccountAvatar` | Initials on a 12% tint of the account color. Use it where the account is the subject: Dashboard cards, Accounts list |
| `Notice` | Inline message, tones `info`, `ok`, `error`. Keeps line breaks (multi-line backend errors). Optional `action` and `onClose` |
| `ProgressBar` | `value` 0..1 or `indeterminate`; tones `brand`, `ok`, `danger`, `idle` |
| `Spinner` | Loader with an optional label (no trailing "…") |
| `EmptyState` | Dashed box with a title and one sentence that says what to do next, with a link to where to do it |
| `Field` + `inputClass` | Label 12px `fg-2`, input `h-control`, hint 12px `fg-3` |
| `Select` | Use it instead of a native `<select>`, whose popup ignores the app theme. A button styled like an input (value, optional leading icon or account dot, `ChevronsUpDown`) that opens a menu-style list (z 50 over a z 40 click-outside layer) with a check on the chosen option, arrow keys, Home/End, Enter and Escape, scrolling past 8 options. Don't wrap it in `Field`: a `<label>` around the list re-opens it on every click, so put the label text in a `span` above it |

**Checkboxes** are drawn in `index.css`, because the native WebKit one is about 13px and ignores the theme: 16px, 4px radius, a 1.5px border at 32% of `fg` (56% on hover), checked = `fg` fill with a check mark in the surface color (`--check-mark` per theme). Use a plain `<input type="checkbox">`; don't restyle it per component.

### Shell and page pieces

- `PageHeader`: draggable 52px toolbar with the title and at most one primary action.
- `Sidebar`: dark shell; logo row, nav, and a footer with the theme switch, connection status and security note.
- `NetworkBanner`: shows itself when offline or unstable.
- `UpdateBanner`: 40px strip under it when a new version is out: version, what installing does (restarts, cancels running transfers), "What's new" (ghost, opens `WhatsNew`), "Install and restart" (secondary) and a close button for this session. While installing it shows download progress. On the first launch after an update it shows once "r2rack was updated to X" with "What's new".
- `WhatsNew` (`src/components/WhatsNew.tsx`, lazy-loaded because of the markdown renderer): modal with the GitHub release notes of a version. Headings and lists use the type scale; links open in the browser. Footer: "View on GitHub" (ghost) and "Install and restart" when that version isn't installed yet, otherwise Close. Also opened from About.

### Browser

- **Toolbar:** Filter, date filter, Actions (only with checked items), Upload, Download, Reload. Below a 672px list the breadcrumb takes its own row.
- `ActionMenu` (`src/components/ActionMenu.tsx`): the toolbar button that opens a menu of actions, each with an icon, a title and a one-line description. The label hides on narrow lists (only the icon and the checked count show); `compact` keeps it hidden until the list is wider, so the breadcrumb keeps room. For R2: Copy to, Move to, Rename (exactly one item checked), Delete. Also used by `ServerView`.
- **List sorting:** the Name, Size and Modified column titles are buttons (`SortHeader`, `src/lib/sort.ts`). Clicking the active one flips the order; a new column starts A–Z for Name, largest/newest first for Size and Modified. The active title is `fg-2` with a 12px arrow. Folders always stay above files and follow the name. One choice for the R2 and server lists, kept in localStorage `r2rack-sort`. Sorting only reorders loaded rows; it never lists again. Column widths: name fluid, size 88px, modified 184px (fits "Apr 22, 2026 at 19:35").
- `DateFilter` (`src/components/DateFilter.tsx`, `src/lib/dateFilter.ts`): calendar button after the Filter field in the R2 and server toolbars. Never a native date input (it ignores the theme).
  - Off: a quiet 28px button with the calendar icon. On: `brand-soft` with a `brand-ink` icon, the period ("Last 7 days", "Dec 9, 2026", "Dec 1 – Dec 10") shown only on wide lists (`@5xl`, else in the tooltip), and an attached × that clears it.
  - The panel: quick choices on the left (Today, Yesterday, Last 7 days, Last 30 days, This month, Last month) and a month calendar on the right (Sunday first, today in `brand-ink`, the range on `brand-soft` with its ends filled `fg`). One click = one day, a second click = a range in either order, with a hover preview.
  - Days are local time, 00:00 of the first day to the end of the last. Only files are filtered; folders stay listed for navigation; files without a date are hidden. The footer then reads "Last 7 days: 4 files". Applies to loaded rows and search results, never lists again, and resets when the folder changes, like Filter.
- **Search:** a 36px bar under the column header, shown only while the Filter has text.
  - Before searching: "Filtering this folder only. Press Enter to search subfolders too" and a small "Search subfolders" button whose tooltip states the cost (1 Class A request per 1,000 files, later searches free).
  - While searching: "N matches · N files searched (N list requests)" in `fg-3` tabular, then "Search further" (only when the index is partial), ghost "Refresh" and "Back to folder". Result rows are normal rows whose name is the path below the folder.
- **Keyboard:** Up/Down move a cursor over the rows (cursor row `bg-raised`; a file under it opens in the detail panel and gets the usual `bg-brand-soft`), Home/End jump, Enter opens a folder or shows the file in `QuickLook`, Backspace or Cmd/Ctrl+Up goes to the parent folder (not while searching) with the cursor on the folder you left. Keys are ignored while typing in a field or with a dialog open.
- **Drop overlay:** dashed `border-brand` box over the list with a single line naming the target folder in mono, and a spinner while files are checked.
- **Bucket management (tree):** account rows show a hover "+" (New bucket) next to reload; bucket rows show a hover "…" that opens the same native menu as right-click (Open, Empty bucket…, Delete bucket…).
  - `NewBucketDialog` checks the name while typing (the hint turns `danger-ink`); "Create bucket" is the primary button, and the new bucket opens.
  - `BucketConfirm` lists the bucket first ("Listing files"), states the file count and size, and for Delete asks to type the bucket name (mono) before the danger button enables, like the Cloudflare dashboard.
  - Both run as delete jobs in Transfers; the tree shows a dismissible `ok` notice at its top.
- `QuickLook` (`src/components/QuickLook.tsx`): full-window preview over a near-black, blurred backdrop (the one place the UI goes dark in the light theme too, like a photo viewer).
  - Opens with Space on the selected file, a double-click on a file row, or the hover "Open large" button on the panel preview.
  - Top bar: name, then "3 of 12 · 8.8 MB · image/jpeg" muted; Download and Close on the right.
  - Round translucent side buttons and the arrow keys move through the files of the current list (folders skipped). Escape, Space or a click on the backdrop closes, and the detail panel then shows the file the viewer ended on.
  - Shares `Preview` (`src/components/Preview.tsx`) with the panel; `large` makes it fill the space. Costs one HEAD and one signed link per file shown, no listing.

### Dialogs

- `ConflictConfirm` (`src/components/ConflictConfirm.tsx`): asks before an upload, copy or move replaces existing objects. The title names the count, a mono list shows the first few keys, and the buttons are Cancel (ghost), Skip existing (secondary, hidden when every file exists) and Replace (danger).
- `DeleteConfirm` (`src/components/DeleteConfirm.tsx`): alert dialog before any delete. The title names the item or the count; the body gives files, total size and the folder in mono, and ends with "This can't be undone". With several items, a mono list of the first eight names. Buttons: Cancel (ghost), Delete (danger).
- `RenameDialog` (`src/components/RenameDialog.tsx`): one mono input, the name selected without its extension. A folder with more than one file asks once more in the same dialog, saying the files are copied inside R2 and each copy is a Class A operation; the primary button then reads "Rename N files".
- `DestinationPicker` (`src/components/DestinationPicker.tsx`): modal for copy and move targets.
  - Accounts and buckets on the left, folders of the chosen bucket on the right, an optional new folder name, and a footer that shows the target (account dot, name, mono path) with "Copy here"/"Move here" as the primary button.
  - It says when data will stream through the computer (other account) and that a move deletes originals. With a single account it links to Accounts to add another.
  - Optional `title` (the wizard uses "Migrate to") and `streamNote`. Without `source` it starts at the first account.
  - `fromServer` (the server's name) replaces the note with "Files pass through this computer, so the speed depends on both connections", plus for a move "Each file is deleted from <server> after its upload succeeds". With no bucket chosen yet it says "Choose a bucket on the left" and the primary button is disabled.
- `MetadataDialog` (`src/components/MetadataDialog.tsx`): "Edit metadata", opened from Actions, the right-click menu and the file detail panel.
  - Five header fields in mono (Content-Type with a list of common types; Cache-Control with preset chips: 1 year immutable, 1 day, 1 hour, No cache), then Custom metadata as name/value rows with Add and a remove button per row.
  - One file: the fields show its current values ("Not set" when empty) and only edited fields are sent.
  - Several items: subtitle "N items in bucket/folder. Only the fields you fill in change", fields say "Leave as is", each optional header has a Remove checkbox, plus "Remove names" (comma separated). More than one file asks once more in the dialog, explaining each file is copied onto itself inside R2 (one Class A operation per file, matching files skipped); the button then reads "Update N files".
  - Transfers shows these jobs as Updating, with a tag icon and no speed.
- `UploadLinkDialog` (`src/components/UploadLinkDialog.tsx`): opened from Upload → "Upload link…" and the folder / empty-area right-click "Create upload link…".
  - A `max-w-md` modal: one sentence on what the link does, the file name as a mono input after the folder path in `fg-3`, a `Select` for 1 hour / 1 day / 7 days, then "Create link".
  - After creating: an info `Notice` when the name exists, a `sunken` box with "Allow uploads from the page" while the bucket's CORS doesn't allow the upload page (Copy stays disabled until then), the link in a read-only mono input with a primary "Copy", and one muted line about who can use it. Changing the name or duration drops the link.
- `BucketSettings` (`src/components/BucketSettings.tsx`): modal (`max-w-2xl`, 640px tall) titled "`bucket` settings" with the account dot and a two-tab segmented control (CORS, Lifecycle) in the header.
  - One intro sentence per tab, one `card` per rule with a trash icon button, and a footer with the save state, "Close"/"Discard" and "Save CORS"/"Save lifecycle" (enabled only when changed).
  - Lists are comma-separated mono inputs; lifecycle actions are a checkbox, an 80px number field and "days".
  - Locked rules show their name, a lock icon and one muted sentence, and can only be removed.

### Servers

- `ServerForm` (`src/components/ServerForm.tsx`): "Add server" / "Edit server", same frame as the account form.
  - Name + color, Host (mono) + 96px Port, User name, then "Log in with" as a three-part segmented control (Key file, SSH agent, Password).
  - Key file: path input with `~/.ssh` suggestions and a "Choose" button, optional passphrase. SSH agent: one info notice, nothing stored. Password: password field ("Stored in keychain" placeholder when kept, Remove as ghost). Optional start folder.
  - Test connection, or Save with no trusted key, shows an info notice with the SHA256 fingerprint in mono and a "Trust" button for a new host. A changed key uses the error tone and a danger "Trust" with a sentence on why that's risky.
  - On the Accounts page, servers have their own section under the accounts: a square avatar with a hard-drive icon on the color tint, `user@host · login · start folder` in mono, and test/edit/remove icon buttons.
- `ServerView` (`src/components/ServerView.tsx`): the Browser's right side for a server, built like the R2 list.
  - Toolbar: Up, breadcrumb from `/` (server dot and name when wide), Filter, an Actions menu once items are checked (Copy to R2…, Move to R2…), "Download folder" / "Download N items" and Refresh (server listings are free, so Refresh is fine).
  - Rows get a link icon for symlinks; the same keyboard keys and `QuickLook` work.
  - Right-click adds Copy to R2… and Move to R2… (Copy this folder to R2… on the empty area); with several items checked they act on all of them.
  - Copy and move open `DestinationPicker` with `fromServer`; a copy with existing files gets `ConflictConfirm`, and a move always gets `ServerMoveConfirm` (`src/components/ServerMoveConfirm.tsx`: "Move 1,240 files from web-01?", files and size, that each file is deleted from the server after its upload and empty folders are removed, links stay; with conflicts "Skip existing" and a danger "Replace and move", else a danger "Move"). The view lists again when a move from this server finishes.
  - The detail panel shows the preview, Download and Copy to R2 side by side, then Path with copy, Server, Size, Type, Modified, Permissions (mono `-rw-r--r--`) and Owner (uid/gid). The footer ends with `user@host` in mono.
  - Tree: a "Servers" label under the accounts with a hover "+", rows with a hard-drive icon and the server dot, and "…" or right-click for Open / Edit server….

### Pages

- **Migrate** (`src/pages/Migrate.tsx`): numbered step cards at the shared page width (forms inside capped at `max-w-2xl`, figure rows at `max-w-2xl` / `max-w-3xl`) (number in mono `fg-3`, then the title). Later steps are dimmed until the earlier one is done.
  1. **Source:** four option tiles (This computer, Server, R2 bucket, Other S3 service); the selected tile uses `brand-soft` with a `brand-ink` border.
     - Server shows a server `Select`, a small folder browser (Up, the path in mono, folders to open; listings are free), "Use this folder" (then "Folder chosen") and the "contents only" checkbox. With no servers it links to Accounts. Step 2 then says files pass through this computer.
     - Other S3 service shows a form (Endpoint with "Leave empty for Amazon S3", Region, Bucket, optional Folder, Access Key ID and Secret Access Key in mono, a path-style checkbox) and "Check connection", which confirms in `ok-ink` ("Connected to host/bucket"). A large S3 migration (100 GB or 1 million files) gets an info notice with a "Super Slurper" link.
  2. **Destination:** `DestinationPicker`.
  3. **Check and start:** Scan, then three figures (Files, Already there, Estimated requests), Skip/Replace radios only when something exists, a free-tier note only when the estimate passes half of one account's free tier, and "Start migration" as the one primary button.
  - While running, the steps are replaced by one card with the job's progress bar (indeterminate while "Checking the destination"), four figures (Copied, Skipped, Failed, Data), Pause/Resume/Retry failed, the failed file list in mono and a link to Transfers. A passed check shows an `ok` notice ("Checked at the destination: 1,240 files there with the same size"); mismatches appear in the failed list with their reason.
  - The wizard's state lives in a module variable, so leaving the page keeps it.
- **Transfers rows:** the action column is a fixed 176px and the progress bar stops at `max-w-md`, so bars line up and keep one length. Running or queued jobs that can be resumed show Pause (ghost) and Cancel (ghost); paused jobs show Resume (secondary) and Cancel, plus one muted line saying what Resume does; failed jobs that can be resumed show Retry (secondary), which redoes only the failed files. `paused` uses the idle tone and a muted dot.
- `UsagePanel` (`src/components/UsagePanel.tsx`, Dashboard): one card per account that has an analytics token. Three meters (Storage, Class A, Class B) with the value and the share of the free tier on the right; the bar turns `danger` from 80%. Under the meters, the largest buckets in mono with their size. Accounts without a token get a quiet row with an "Add token" button that opens the account form focused on the token field. Never show a total across accounts.
- `McpCard` (`src/components/McpCard.tsx`, About, under the app card): title "AI assistants (MCP)", one paragraph saying what an assistant can and can't do, and a secondary "Turn on"/"Turn off" button on the right.
  - When on: one row per installed client (name, status line in `ok-ink` / `fg-3` / `danger-ink`, Connect or Update as a small secondary button, Remove as ghost). After Connect the status says what to restart.
  - Clients that aren't installed are named in one muted line. A closed "Set up another client by hand" disclosure holds the generic JSON snippet with a copy icon button. A one-line note about the 50-listing limit ends the card.

## Connection status

- The **offline** state (red banner, red dot in the sidebar) comes from `check_network` in Rust: a TCP connect to 1.1.1.1:443 every 10 seconds while online and every 3 seconds while offline. WKWebView's `navigator.onLine` is not reliable, so browser events only trigger an extra check.
- An R2 call that fails with a network error (timeout, connection failed or dropped) marks the connection **unstable** for 30 seconds (orange banner). The next successful R2 call clears it. This logic lives in `src/lib/network.ts`, fed by the `invoke` wrapper in `src/lib/api.ts` and by transfer errors.
- When you add a new remote command, add it to the `REMOTE` set in `api.ts`.

## Copy (English)

UI copy is English, in a plain, practical register, so the app works for anyone. These rules apply to every string, including errors produced in Rust.

- **Sentence case** for titles, labels and buttons: "Add account", "Recent transfers".
- **No trailing period** on titles, labels, buttons, hints, empty states or one-line messages: "Empty folder", "Saved", "Select a bucket on the left". Multi-sentence paragraphs and errors keep their periods.
- **No exclamation marks.** No greetings beyond the first-run "Welcome to r2rack" eyebrow, and no emoji.
- **Buttons are verbs:** "Add account", "Save", "Cancel", "Download", "Load more", "Show". An ellipsis on a button or menu item ("To folder…", "As ZIP…") means a dialog opens next.
- **Loading states name the thing:** "Loading accounts", "Loading folder", "Listing files". No trailing "…".
- **Errors say what happened and what to do:** "Wrong Secret Access Key", "This token can't list buckets. Edit the account and enter the bucket names manually."
- **Use Cloudflare's own terms**, so users recognize them: bucket, Account ID, Access Key ID, Secret Access Key, API token, Admin Read.
- **Counts** use the plural noun: "3 files", "12 folders", "2 buckets". Numbers use en-US formatting ("1,240", "2.2 GB") via `src/lib/format.ts`.
- **Security claims stay factual.** Say *where* things are stored ("Credentials stay in this device's keychain. Files go directly to Cloudflare or your servers"). Don't make absolute promises like "100% secure".
- **Say the security claim once per place it matters:** the sidebar footer (always visible), the Accounts page and the secret field in the form. Not on every screen. Accurate wording: the secret is *stored* in the keychain and *signs* requests; it is never "sent" anywhere.
- **No AI-sounding patterns** (checked against blader/humanizer): no "not X, but Y" or "X, no Y" tails that deny something nobody claimed, no em dashes in UI strings (use a comma, semicolon or period), straight quotes `"…"`, no repeating the same list twice on one screen, none of "seamless", "effortless", "powerful", "unlock".

## Checklist for new UI

- [ ] Only semantic color tokens; one orange thing per view at most, plus progress
- [ ] Sizes from the type scale; figures `tabular-nums`; no arbitrary pixel values
- [ ] Icons from lucide at 16 or 14, `text-fg-3`, with labels on icon-only buttons
- [ ] Hover, focus-visible and disabled states present
- [ ] Copy follows the rules above (sentence case, no trailing periods on short strings, no "!")
- [ ] Checked at 900, 1000 and 1440 window widths, in both light and dark themes
- [ ] Controls use `h-control`, dialog buttons sit in `DialogActions`, and the screen was checked with `data-platform` set to `windows` (see [Platforms](#platforms))
- [ ] A new page uses `PageHeader` (drag region) and no tagline
- [ ] The account dot appears wherever an account is named

## Website

All pages in `site/` are static HTML sharing `site/home.css`.

### Landing page (`site/index.html`)

- **Rhythm:** dark first, one idea per full-width section. Black sections (`#000`, text `#f5f5f7`, secondary `#a1a1a6`) alternate with off-white ones (`#f5f5f7`, text `#1d1d1f`, secondary `#6e6e73`).
- **Headlines:** large (h1 up to 96px, h2 up to 64px, weight 600, tight tracking), ending without a period except where two short sentences stand together ("Every R2 account. One app").
- **Accent:** the app's orange is the only accent: pill buttons with dark text, eyebrows and text links (`#c2560e` on light, `#ff9a47` on dark).
- **Screenshots and clips:** the real app with the sample data, in the theme of their section, rounded 18px with a hairline and a soft shadow. The Browse, Sort and filter, Servers, Transfers and Migrate sections show short muted looping clips that play only while on screen (the poster instead with reduced motion).
- **Motion:** sections fade and rise once when they enter, screenshots rise and scale from 96%, and the "Why it exists" statement lights up sentence by sentence. Nothing moves with `prefers-reduced-motion` or without JavaScript.
- **Navbar:** flat black like the hero at the top; once the page scrolls it becomes a centered, fully rounded floating pill of dark glass (blur 24px, 74% opacity), keeping its 52px height so nothing shifts. On phones (≤ 600px) the logo shows only the icon.
- **Small screens:** up to 760px wide the nav shows only the logo and a menu button. The menu opens the links as a full-screen black list (large type, hairlines between items) ending in a full-width orange Download button, and closes on a link, Escape or when the window grows. Tiles go two per row up to 900px (the last one full width) and one per row up to 600px. Nothing may scroll sideways at 390, 768 or 1024px.
- **Back to top:** a round button bottom right after the first screen, hidden while the phone menu is open.

### Docs pages (`site/docs.html`, `site/mcp.html`)

Generated from `docs/GUIDE.md` (Get started, `/docs`) and `docs/MCP.md` (MCP guide, `/mcp`) by `scripts/site-docs.mjs`. Same navbar as the landing page, with "Docs" (or "AI assistants" on the MCP guide) marked as the current page.

- A dark hero with a "Docs · …" eyebrow and the title (the MCP guide adds the example questions as chat bubbles), then the guide on the off-white background with tables and code in white rounded cards.
- Left column, sticky: a "Docs" switcher listing every docs page (current one in primary text, weight 500), a hairline, then "On this page" with the sections, marking the one being read. Up to 860px the contents list hides and the switcher becomes a row of pill links above the guide.
- Every code example has a Copy pill in its top-right corner (turns orange with "Copied"). The block is wrapped so the button doesn't scroll with long lines, and on phones the code starts below it.
- Paths in tables (anything with a "/" or ending in ".exe") copy on click or Enter.

### Upload page (`site/upload.html`)

On black with only the logo at the top (recipients don't need the site links): an "Upload link" eyebrow, a large "Upload a file", the name the file is saved as and until when, one large rounded drop tile with an upload icon (the chosen file shows inside it), an orange pill Upload button, an orange progress bar, and green or red messages. Errors say what to do: expired → ask for a new link; blocked → the sender allows uploads in r2rack.

### Download stats (`site/stats.html`, unlisted)

- **Header:** compact and dark, with a left-aligned title and a green "Live from GitHub" dot in the nav (amber when it falls back to the last snapshot). Four dark tiles: installer downloads, update checks, GitHub stars, latest version, each with a muted line for the change ("+3 in the last 7 days", the increase in orange).
- **Main chart:** a white card on off-white with segmented controls (Per day / Total / By release, and 30 days / All). Orange bars with rounded tops, today's bar lighter while it is still counting; the total as an orange line over a faint fill with a dashed crosshair; tooltips on hover or touch; "Show as a table". Charts are drawn at the card's real width so labels never stretch.
- **Below:** By system (macOS / Windows / Linux with orange bars and shares, file types indented under each with thin grey bars) next to By version (release date, a "Latest" tag, small orange bars beside the installer counts, hidden on phones), and a collapsed "How these numbers are counted".
