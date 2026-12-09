# r2rack for AI assistants (MCP)

r2rack can act as a read-only [Model Context Protocol](https://modelcontextprotocol.io) server. Claude Code, Claude Desktop, Codex, OpenCode, Cursor, Gemini CLI, Windsurf, VS Code and other MCP clients can then read the R2 accounts you saved in r2rack and answer questions such as:

- "Which bucket holds last month's invoices?"
- "Read `config/app.json` in the assets bucket and tell me what changed."
- "Give me a download link for `exports/report.csv` that works for an hour."
- "How close is each of my accounts to the free tier?"

Also on the website: [r2rack.jutionck.com/mcp.html](https://r2rack.jutionck.com/mcp.html).

## What an assistant can and can't do

| Can | Can't |
|---|---|
| List your accounts, buckets and one folder at a time | Upload, rename, move, copy or delete anything |
| Show a file's size, type, date, ETag and metadata | See your Secret Access Keys or analytics tokens |
| Read the first 256 KB of a text file | Read binary files (images, ZIPs, video) |
| Create a download link that expires (1 minute to 24 hours) | Change account settings |
| Read storage and operations for an account with an analytics token | Add usage across accounts (each account is compared with its own free tier) |

There is no server in between. The client starts r2rack on your computer (`r2rack mcp`), r2rack reads its own database and your OS keychain, and talks to R2 directly, the same way the app does.

## 1. Turn it on

Open r2rack, go to **About → AI assistants (MCP)** and click **Turn on**. It is off by default. While it's off, every request from an assistant is refused with a message that says how to turn it on.

The r2rack window doesn't need to stay open: the client starts its own r2rack process when it needs one.

## 2. Connect your client

Under **Turn off**, r2rack lists the MCP clients it finds on your computer. Click **Connect** next to one:

| Client | What Connect changes |
|---|---|
| Claude Code | Runs `claude mcp add --scope user r2rack -- <r2rack> mcp` |
| Claude Desktop | `claude_desktop_config.json` in Claude's settings folder |
| Codex | `~/.codex/config.toml`, table `[mcp_servers.r2rack]` |
| OpenCode | `~/.config/opencode/opencode.json`, key `mcp` |
| Cursor | `~/.cursor/mcp.json` |
| Gemini CLI | `~/.gemini/settings.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| VS Code | `mcp.json` in VS Code's user settings folder, key `servers` |

Connect only adds or replaces the `r2rack` entry. Your other servers and settings stay as they were, and the original file is kept once as `<file>.r2rack-backup`. If a config file contains comments, r2rack doesn't touch it and asks you to add the entry by hand.

Then start a new session in the client (or restart it). The row says what to restart.

**Update** appears when a client points at another copy of r2rack, for example after you moved the app. Release builds also fix this on their own the next time r2rack starts, for every client except Claude Code. **Remove** takes the entry out again.

## Set it up by hand

Every client needs the same two things: the path to the r2rack executable, and the argument `mcp`. The About page shows the exact path for your computer under **Set up another client by hand**. Usual locations:

| System | Path |
|---|---|
| macOS | `/Applications/r2rack.app/Contents/MacOS/r2rack` |
| Windows | the `r2rack.exe` in r2rack's install folder |
| Linux (`.deb`, `.rpm`) | `/usr/bin/r2rack` |
| Linux (AppImage) | the `.AppImage` file itself |

In the examples, replace `R2RACK` with that path.

**Claude Code**

```sh
claude mcp add --scope user r2rack -- R2RACK mcp
```

**Claude Desktop, Cursor, Gemini CLI, Windsurf** and most other clients:

```json
{
  "mcpServers": {
    "r2rack": { "command": "R2RACK", "args": ["mcp"] }
  }
}
```

**Codex** (`~/.codex/config.toml`), or `codex mcp add r2rack -- R2RACK mcp`:

```toml
[mcp_servers.r2rack]
command = "R2RACK"
args = ["mcp"]
```

**OpenCode** (`opencode.json`):

```json
{
  "mcp": {
    "r2rack": { "type": "local", "command": ["R2RACK", "mcp"], "enabled": true }
  }
}
```

**VS Code** (`mcp.json`):

```json
{
  "servers": {
    "r2rack": { "type": "stdio", "command": "R2RACK", "args": ["mcp"] }
  }
}
```

## 3. Ask

Ask in plain words. Mentioning r2rack, an account name or a bucket name helps the assistant pick the right tools: "In my r2rack account Studio, what's in the `backups/` folder of the media bucket?"

### Shortcuts (prompts)

r2rack also offers ready-made prompts. In Claude Code they appear as slash commands when you type `/r2rack` (the exact name depends on the Claude Code version, for example `/mcp__r2rack__usage`). Other clients show them in their prompt or command menu.

| Prompt | Arguments | What it does |
|---|---|---|
| `usage` | account (optional) | Storage and operations this month for one or every account, each against its own free tier |
| `browse` | account, bucket (optional), folder (optional) | The buckets of an account, or one folder of a bucket |
| `find` | account, bucket, name, folder (optional) | Files and folders whose name contains the text, any file type, with at most 10 listings |
| `read` | account, bucket, key | Reads a text file and summarizes it |
| `link` | account, bucket, key | A download link that works for 1 hour |

Accounts can be given by name (not case-sensitive) or by id.

## Tools

These are the tools the assistant calls. All of them are marked read-only.

| Tool | R2 cost | Notes |
|---|---|---|
| `list_accounts` | none | Names, ids, hand-entered bucket names, whether usage is available. Never keys |
| `list_buckets` | 1 Class A | Falls back to the hand-entered names for bucket-scoped tokens |
| `list_objects` | 1 Class A per page | One folder, up to 1,000 entries per page (200 by default), `nextCursor` for the next page |
| `get_object_info` | 1 Class B | Size, content type, last modified, ETag, custom metadata |
| `read_text_file` | 1 Class B | First 256 KB, refuses binary files |
| `create_download_link` | none | Presigned GET URL, 1 to 1,440 minutes (60 by default). Anyone with the link can download the file until it expires |
| `get_usage` | none | Cloudflare GraphQL Analytics, cached for 10 minutes. Needs the account's analytics token |

## Costs and limits

- Listing is a billed R2 Class A operation. Each assistant session (one r2rack process) stops after **50 listings** and tells the assistant to ask you before going on. Starting a new session resets the count.
- `find` and the server instructions ask the assistant to list one folder at a time and never crawl a whole bucket. R2 has no search by name, so a file deep in a large bucket can be missed; the assistant says which folders it didn't check.
- Reading files and file details are Class B operations, which are much cheaper. Usage queries and download links don't touch R2 billing.

## Privacy and safety

- Keys stay in the OS keychain. No tool returns a key or token, and error messages never contain one.
- r2rack opens its database read-only in MCP mode and never changes it from there.
- What the assistant reads (file names, text file contents, usage) is sent to the assistant's model provider like anything else in that chat. Only turn MCP on for accounts you're comfortable sharing that way.
- Download links work for anyone who has them until they expire. Share them only where you meant to.

## Troubleshooting

| Problem | Fix |
|---|---|
| "AI assistant access is off" | Turn it on under About → AI assistants (MCP). No restart needed |
| "No r2rack data found" | Open r2rack once and add an account |
| macOS asks whether r2rack may use your keychain | Click **Always Allow**. It may ask again after r2rack is updated or rebuilt |
| The client doesn't list r2rack | Start a new session or restart the client after connecting. In Claude Code, `claude mcp list` shows whether it's connected |
| "Set up with another copy of r2rack" | Click **Update**, or start the installed r2rack once |
| "The file has comments or isn't plain JSON" | Add the entry by hand (see above) |
| "Stopped after 50 listings" | Start a new session in the client, or ask more specific questions |

## Turn it off or remove it

- **Turn off** on the About page blocks every assistant at once; the entries in the clients stay, so turning it on again needs no setup.
- **Remove** next to a client takes r2rack out of that client's settings.

## For contributors

The server lives in `src-tauri/src/mcp.rs` (tools, prompts, `r2rack mcp` entry point) and `src-tauri/src/mcp_clients.rs` (detecting and configuring clients). It uses the official Rust SDK [`rmcp`](https://github.com/modelcontextprotocol/rust-sdk) over stdio. A quick check without a client:

```sh
cd src-tauri && cargo build
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | ./target/debug/r2rack mcp
```

Or use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector): `npx @modelcontextprotocol/inspector ./target/debug/r2rack mcp`.

Tools must stay read-only, never return secrets, and write diagnostics to stderr only (stdout carries the protocol).
