import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { api, errorMessage, type McpSettings } from "../lib/api";
import { Button, IconButton, cx } from "./ui";

type Client = "code" | "desktop";

const CLIENTS: [Client, string][] = [
  ["code", "Claude Code"],
  ["desktop", "Claude Desktop, Cursor"],
];

/** Quote a path with spaces for the shell. */
const quote = (p: string) => (/[\s'$`\\]/.test(p) && !p.includes('"') ? `"${p}"` : p);

function snippet(client: Client, command: string): string {
  if (client === "code") return `claude mcp add r2rack -- ${quote(command)} mcp`;
  return [
    "{",
    '  "mcpServers": {',
    '    "r2rack": {',
    `      "command": ${JSON.stringify(command)},`,
    '      "args": ["mcp"]',
    "    }",
    "  }",
    "}",
  ].join("\n");
}

/** About → AI assistants: opt-in for the read-only MCP server (`r2rack mcp`) plus setup snippets. */
export default function McpCard() {
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [client, setClient] = useState<Client>("code");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.getMcpSettings().then(setSettings, (e) => setError(errorMessage(e)));
  }, []);

  async function toggle() {
    if (!settings) return;
    setBusy(true);
    setError("");
    try {
      await api.setMcpEnabled(!settings.enabled);
      setSettings({ ...settings, enabled: !settings.enabled });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const text = settings ? snippet(client, settings.command) : "";

  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  return (
    <div className="card p-6">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-medium">AI assistants (MCP)</h2>
          <p className="mt-1 text-sm text-fg-2">
            Let Claude, Cursor and other MCP clients read your accounts: list buckets and folders, read text files,
            create download links and check usage. They can't upload, change or delete anything, and keys never leave
            the keychain.
          </p>
        </div>
        <Button loading={busy} disabled={!settings} onClick={toggle}>
          {settings?.enabled ? "Turn off" : "Turn on"}
        </Button>
      </div>

      {error && <p className="mt-3 text-sm text-danger-ink">{error}</p>}

      {settings?.enabled && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="flex items-center gap-1" role="tablist">
            {CLIENTS.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={client === id}
                onClick={() => setClient(id)}
                className={cx(
                  "h-7 rounded-md px-3 text-sm transition-colors duration-150 ease-out",
                  client === id ? "bg-raised font-medium text-fg ring-1 ring-line" : "text-fg-2 hover:text-fg",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="mt-3 text-xs text-fg-3">
            {client === "code"
              ? "Run this in a terminal:"
              : "Add this to the client's MCP config (claude_desktop_config.json or .cursor/mcp.json):"}
          </p>
          <div className="mt-2 flex items-start gap-2">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-raised p-3 font-mono text-xs text-fg ring-1 ring-line select-text">
              {text}
            </pre>
            <IconButton label={copied ? "Copied" : "Copy"} onClick={copy}>
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </IconButton>
          </div>
          <p className="mt-3 text-xs text-fg-3">
            Listing folders is a billed R2 Class A operation, so each assistant session stops after 50 listings.
          </p>
        </div>
      )}
    </div>
  );
}
