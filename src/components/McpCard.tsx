import { useEffect, useState } from "react";
import { Check, ChevronRight, Copy } from "lucide-react";
import { api, errorMessage, type McpClient, type McpSettings } from "../lib/api";
import { Button, IconButton, cx } from "./ui";

/** Generic setup for clients r2rack doesn't know. */
function snippet(command: string): string {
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

/** About → AI assistants: opt-in for the read-only MCP server (`r2rack mcp`) and one-click client setup. */
export default function McpCard() {
  const [settings, setSettings] = useState<McpSettings | null>(null);
  const [clients, setClients] = useState<McpClient[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [justConnected, setJustConnected] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api.getMcpSettings().then(setSettings, (e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    if (settings?.enabled) api.listMcpClients().then(setClients, (e) => setError(errorMessage(e)));
  }, [settings?.enabled]);

  async function toggle() {
    if (!settings) return;
    setBusy("toggle");
    setError("");
    try {
      await api.setMcpEnabled(!settings.enabled);
      setSettings({ ...settings, enabled: !settings.enabled });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  }

  async function change(c: McpClient, connect: boolean) {
    setBusy(c.id);
    setError("");
    try {
      const next = connect ? await api.connectMcpClient(c.id) : await api.disconnectMcpClient(c.id);
      setClients((list) => list.map((x) => (x.id === next.id ? next : x)));
      setJustConnected(connect ? c.id : null);
    } catch (e) {
      setError(`${c.name}: ${errorMessage(e)}`);
    } finally {
      setBusy("");
    }
  }

  async function copy() {
    if (!settings) return;
    await navigator.clipboard.writeText(snippet(settings.command));
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  }

  const installed = clients.filter((c) => c.state !== "missing");
  const missing = clients.filter((c) => c.state === "missing");

  return (
    <div className="card p-6">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-medium">AI assistants (MCP)</h2>
          <p className="mt-1 text-sm text-fg-2">
            Let Claude, Codex, Cursor and other MCP clients read your accounts: list buckets and folders, read text
            files, create download links and check usage. They can't upload, change or delete anything, and keys never
            leave the keychain.
          </p>
        </div>
        <Button loading={busy === "toggle"} disabled={!settings} onClick={toggle}>
          {settings?.enabled ? "Turn off" : "Turn on"}
        </Button>
      </div>

      {error && <p className="mt-3 text-sm text-danger-ink">{error}</p>}

      {settings?.enabled && (
        <div className="mt-4 border-t border-line pt-4">
          <p className="text-xs text-fg-3">Connect adds r2rack to the client's settings and keeps everything else</p>
          <ul className="mt-2 divide-y divide-line">
            {installed.map((c) => (
              <li key={c.id} className="flex min-h-10 items-center gap-3 py-1.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{c.name}</p>
                  <p
                    className={cx(
                      "truncate text-xs",
                      c.state === "error" ? "text-danger-ink" : c.state === "connected" ? "text-ok-ink" : "text-fg-3",
                    )}
                    title={c.configPath ?? undefined}
                  >
                    {c.state === "connected"
                      ? justConnected === c.id
                        ? `Connected. ${c.restart}`
                        : "Connected"
                      : c.state === "outdated"
                        ? "Set up with another copy of r2rack"
                        : c.state === "error"
                          ? c.detail
                          : "Not connected"}
                  </p>
                </div>
                {c.state === "connected" ? (
                  <Button variant="ghost" size="sm" loading={busy === c.id} onClick={() => change(c, false)}>
                    Remove
                  </Button>
                ) : c.state !== "error" ? (
                  <Button size="sm" loading={busy === c.id} onClick={() => change(c, true)}>
                    {c.state === "outdated" ? "Update" : "Connect"}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {missing.length > 0 && (
            <p className="mt-2 text-xs text-fg-3">Not found on this computer: {missing.map((c) => c.name).join(", ")}</p>
          )}

          <details className="group mt-4">
            <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-fg-2 hover:text-fg">
              <ChevronRight size={14} className="transition-transform duration-150 group-open:rotate-90" />
              Set up another client by hand
            </summary>
            <p className="mt-2 text-xs text-fg-3">
              Run this program with the argument <span className="font-mono">mcp</span>. Most clients accept:
            </p>
            <div className="mt-2 flex items-start gap-2">
              <pre className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-raised p-3 font-mono text-xs text-fg ring-1 ring-line select-text">
                {snippet(settings.command)}
              </pre>
              <IconButton label={copied ? "Copied" : "Copy"} onClick={copy}>
                {copied ? <Check size={16} /> : <Copy size={16} />}
              </IconButton>
            </div>
          </details>

          <p className="mt-4 text-xs text-fg-3">
            Listing folders is a billed R2 Class A operation, so each assistant session stops after 50 listings.
          </p>
        </div>
      )}
    </div>
  );
}
