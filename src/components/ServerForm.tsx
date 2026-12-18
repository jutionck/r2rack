import { createPortal } from "react-dom";
import { useEffect, useState, type FormEvent } from "react";
import { Check, FolderOpen, X } from "lucide-react";
import { api, errorMessage, type Server, type ServerAuth, type ServerInput, type ServerTest } from "../lib/api";
import { ACCOUNT_COLORS } from "./AccountForm";
import { Button, DialogActions, Field, IconButton, Notice, inputClass } from "./ui";

const AUTHS: { value: ServerAuth; label: string }[] = [
  { value: "key", label: "Key file" },
  { value: "agent", label: "SSH agent" },
  { value: "password", label: "Password" },
];

export default function ServerForm({
  server,
  onClose,
  onSaved,
}: {
  server?: Server;
  onClose: () => void;
  onSaved: (s: Server) => void;
}) {
  const editing = !!server;
  const [name, setName] = useState(server?.name ?? "");
  const [host, setHost] = useState(server?.host ?? "");
  const [port, setPort] = useState(String(server?.port ?? 22));
  const [username, setUsername] = useState(server?.username ?? "");
  const [auth, setAuth] = useState<ServerAuth>(server?.auth ?? "key");
  const [keyPath, setKeyPath] = useState(server?.keyPath ?? "");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [startDir, setStartDir] = useState(server?.startDir ?? "");
  const [color, setColor] = useState(server?.color ?? ACCOUNT_COLORS[1]);
  const [hostKey, setHostKey] = useState<string | null>(server?.hostKey ?? null);
  const [keys, setKeys] = useState<string[]>([]);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<ServerTest | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A stored secret only applies to the login method it was saved for.
  const storedSecret = !!server?.hasSecret && server.auth === auth && !clearSecret;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    api
      .listSshKeys()
      .then((k) => {
        setKeys(k);
        if (!server && k.length > 0) setKeyPath((p) => p || k[0]);
      })
      .catch(() => {});
  }, [server]);

  const input = (trusted = hostKey): ServerInput => ({
    name,
    host,
    port: Number(port) || 0,
    username,
    auth,
    keyPath: auth === "key" ? keyPath : null,
    secret: auth === "agent" ? null : secret || null,
    clearSecret: auth === "agent" || clearSecret,
    color,
    startDir,
    hostKey: trusted,
  });

  async function runTest(trusted = hostKey) {
    setTesting(true);
    setError(null);
    setTest(null);
    try {
      setTest(await api.testServer(input(trusted), server?.id));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTesting(false);
    }
  }

  function trust(fp: string) {
    setHostKey(fp);
    runTest(fp);
  }

  async function pickKey() {
    try {
      const p = await api.pickSshKey();
      if (p) setKeyPath(p);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      // Never save a server whose host key nobody looked at: check it first.
      if (!hostKey) {
        const t = await api.testServer(input(), server?.id).catch(() => null);
        if (t && t.status !== "ok") {
          setTest(t);
          return;
        }
      }
      const saved = editing ? await api.updateServer(server.id, input()) : await api.createServer(input());
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  // Changing where we connect means the trusted key no longer applies.
  function changeHost(v: string) {
    setHost(v);
    setTest(null);
    if (v.trim() !== server?.host) setHostKey(null);
    else setHostKey(server?.hostKey ?? null);
  }

  return createPortal(
    <div
      className="animate-fade fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        onSubmit={submit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="server-form-title"
        className="animate-enter flex max-h-full w-full max-w-lg flex-col rounded-2xl bg-surface shadow-[0_8px_24px_rgba(0,0,0,0.12)] ring-1 ring-line"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pr-3 pl-6">
          <h2 id="server-form-title" className="text-base font-medium">
            {editing ? "Edit server" : "Add server"}
          </h2>
          <IconButton label="Close" type="button" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </div>

        <div className="space-y-4 overflow-auto px-6 py-5">
          <div className="grid grid-cols-[1fr_auto] items-end gap-4">
            <Field label="Name">
              <input
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Web server, Backup box"
                autoFocus
                required
              />
            </Field>
            <div>
              <span className="text-xs font-medium text-fg-2">Color</span>
              <div className="mt-1 flex h-8 items-center gap-1.5">
                {ACCOUNT_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    aria-label={`Color ${c}`}
                    aria-pressed={color === c}
                    className="flex h-5 w-5 items-center justify-center rounded-full ring-1 ring-black/10 ring-inset transition-transform duration-150 ease-out active:scale-90"
                    style={{ backgroundColor: c }}
                  >
                    {color === c && <Check size={12} className="text-white" style={{ strokeWidth: 2.5 }} />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[1fr_96px] gap-4">
            <Field label="Host">
              <input
                className={`${inputClass} font-mono`}
                value={host}
                onChange={(e) => changeHost(e.target.value)}
                placeholder="vps.example.com"
                spellCheck={false}
                autoCapitalize="off"
                required
              />
            </Field>
            <Field label="Port">
              <input
                className={`${inputClass} font-mono tabular-nums`}
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                inputMode="numeric"
                required
              />
            </Field>
          </div>

          <Field label="User name">
            <input
              className={`${inputClass} font-mono`}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="root"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              required
            />
          </Field>

          <div>
            <span className="text-xs font-medium text-fg-2">Log in with</span>
            <div role="radiogroup" aria-label="Log in with" className="mt-1 flex rounded-lg bg-raised p-0.5">
              {AUTHS.map((a) => (
                <button
                  key={a.value}
                  type="button"
                  role="radio"
                  aria-checked={auth === a.value}
                  onClick={() => {
                    setAuth(a.value);
                    setSecret("");
                    setTest(null);
                  }}
                  className={
                    auth === a.value
                      ? "h-7 flex-1 rounded-md bg-surface text-sm font-medium text-fg shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-line"
                      : "h-7 flex-1 rounded-md text-sm text-fg-2 hover:text-fg"
                  }
                >
                  {a.label}
                </button>
              ))}
            </div>
          </div>

          {auth === "key" && (
            <>
              <Field label="Private key" hint="The file stays where it is. r2rack only keeps its path">
                <div className="flex gap-2">
                  <input
                    className={`${inputClass} font-mono`}
                    value={keyPath}
                    onChange={(e) => setKeyPath(e.target.value)}
                    list="ssh-keys"
                    placeholder="~/.ssh/id_ed25519"
                    spellCheck={false}
                    required
                  />
                  <datalist id="ssh-keys">
                    {keys.map((k) => (
                      <option key={k} value={k} />
                    ))}
                  </datalist>
                  <Button type="button" icon={<FolderOpen size={16} />} onClick={pickKey}>
                    Choose
                  </Button>
                </div>
              </Field>
              <SecretField
                label="Passphrase (optional)"
                hint="Only if the key has one. Stored in the keychain"
                value={secret}
                onChange={setSecret}
                stored={storedSecret}
                onClear={() => setClearSecret(true)}
              />
            </>
          )}
          {auth === "agent" && (
            <Notice>
              Uses the keys loaded in your SSH agent (ssh-agent, 1Password, Secretive, or Pageant on Windows). Nothing
              is stored in r2rack.
            </Notice>
          )}
          {auth === "password" && (
            <SecretField
              label="Password"
              hint={storedSecret ? "Leave empty to keep the stored password" : "Stored in the keychain"}
              value={secret}
              onChange={setSecret}
              stored={storedSecret}
              required={!storedSecret}
              onClear={() => setClearSecret(true)}
            />
          )}

          <Field label="Start folder (optional)" hint="Opened first in the Browser. Empty opens the home folder">
            <input
              className={`${inputClass} font-mono`}
              value={startDir}
              onChange={(e) => setStartDir(e.target.value)}
              placeholder="/var/www"
              spellCheck={false}
            />
          </Field>

          {hostKey && (!test || test.status === "ok") && (
            <p className="text-xs text-fg-3">
              Trusted host key <span className="font-mono break-all text-fg-2">{hostKey}</span>
            </p>
          )}
          {test?.status === "ok" && (
            <Notice tone="ok">
              {test.home ? `Connected. Opens in ${test.home}` : "Connected"}
            </Notice>
          )}
          {test?.status === "unknownHost" && test.fingerprint && (
            <HostKeyNote
              fingerprint={test.fingerprint}
              text="New server. Compare this fingerprint with the output of ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub on the server, then trust it."
              onTrust={trust}
            />
          )}
          {test?.status === "changedHost" && test.fingerprint && (
            <HostKeyNote
              danger
              fingerprint={test.fingerprint}
              text="The server's host key changed since you trusted it. That's normal after a reinstall, but it can also mean someone is intercepting the connection. Trust the new key only if you know why it changed."
              onTrust={trust}
            />
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </div>

        <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-t border-line px-6">
          <Button type="button" onClick={() => runTest()} loading={testing} disabled={saving}>
            Test connection
          </Button>
          <DialogActions>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={saving}>
              Save
            </Button>
          </DialogActions>
        </div>
      </form>
    </div>,
    document.body,
  );
}

function SecretField({
  label,
  hint,
  value,
  onChange,
  stored,
  required,
  onClear,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  stored: boolean;
  required?: boolean;
  onClear: () => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <input
          type="password"
          className={`${inputClass} font-mono`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={stored ? "Stored in keychain" : ""}
          spellCheck={false}
          autoComplete="off"
          required={required}
        />
        {stored && !value && (
          <Button type="button" variant="ghost" onClick={onClear}>
            Remove
          </Button>
        )}
      </div>
    </Field>
  );
}

function HostKeyNote({
  fingerprint,
  text,
  danger,
  onTrust,
}: {
  fingerprint: string;
  text: string;
  danger?: boolean;
  onTrust: (fp: string) => void;
}) {
  return (
    <Notice
      tone={danger ? "error" : "info"}
      action={
        <Button type="button" size="sm" variant={danger ? "danger" : "secondary"} onClick={() => onTrust(fingerprint)}>
          Trust
        </Button>
      }
    >
      {text}
      <span className="mt-1 block font-mono break-all">{fingerprint}</span>
    </Notice>
  );
}
