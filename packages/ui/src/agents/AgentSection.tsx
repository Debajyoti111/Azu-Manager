import { useState, type SyntheticEvent } from 'react';
import type { AgentLevel, AgentStatus, AgentsApi } from '../api.js';
import { useConfirm } from '../components/Confirm.js';
import { useApp, useData } from '../context.js';
import { PlusAsk } from '../plus/PlusAsk.js';
import { useLimits } from '../plus/use-plus.js';
import { PasswordAsk } from '../sync/parts.js';
import { claudeCodeCommand, claudeDesktopConfig } from './setup.js';

const LEVELS: readonly (readonly [AgentLevel, string])[] = [
  ['read', 'Read only'],
  ['edit', 'Read and add/edit'],
  ['full', 'Everything, including moving to Trash'],
];

const when = (ms: number | null): string => (ms === null ? 'never' : new Date(ms).toLocaleString());

const ENDED: Readonly<Record<AgentStatus['activity'][number]['outcome'], string>> = {
  started: ' (running)',
  done: '',
  failed: ' (not done)',
  unknown: ' (may have been applied)',
};

/** A change that widens access, held until the password is typed. */
interface Asked {
  readonly action: string;
  readonly run: (password: string) => Promise<{ ok: true } | { ok: false; message: string }>;
}

export function AgentSection() {
  const { api } = useApp();
  return (
    <section className="azu-group azu-agents" aria-labelledby="azu-agents">
      <h2 id="azu-agents" className="azu-group-title">
        Connect AI assistants
      </h2>
      {api.agents ? (
        <Agents agents={api.agents} />
      ) : (
        <p className="azu-muted">
          This works in the Questline app for Windows. Tasks an assistant adds there reach this
          device through sync.
        </p>
      )}
    </section>
  );
}

function Agents({ agents }: { readonly agents: AgentsApi }) {
  const { api, refresh } = useApp();
  const confirm = useConfirm();
  const { agentAccess } = useLimits();
  const loaded = useData(() => agents.status(), 'agents');
  const locked = api.profile().hasPassword;
  const [asked, setAsked] = useState<Asked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);

  if (loaded.state === 'loading') return <p className="azu-muted">Checking…</p>;
  if (loaded.state === 'error')
    return (
      <>
        <p className="azu-error" role="alert">
          Could not read the assistant settings: {loaded.error}
        </p>
        {/* Also the way out of a damaged file: turning off replaces it with an empty one. */}
        <button
          type="button"
          className="azu-text-button azu-danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void agents.setEnabled(false, null).then((r) => {
              setBusy(false);
              if (r.ok) refresh();
              else setError(r.message);
            });
          }}
        >
          Turn off assistant access
        </button>
        {error && (
          <p className="azu-error" role="alert">
            {error}
          </p>
        )}
      </>
    );
  const status = loaded.data;

  const perform = (work: Asked['run'], password: string) => {
    setBusy(true);
    setError(null);
    void work(password).then((r) => {
      setBusy(false);
      if (r.ok) {
        setAsked(null);
        refresh();
      } else setError(r.message);
    });
  };
  /** Widening access asks the profile's password first, when it has one. */
  const widen = (action: string, run: Asked['run']) => {
    setError(null);
    if (locked) setAsked({ action, run });
    else perform(run, '');
  };
  const password = (p: string) => (locked ? p : null);

  const passwordAsk = asked && (
    <PasswordAsk
      label="Your password"
      action={asked.action}
      busy={busy}
      error={error}
      onSubmit={(p) => {
        perform(asked.run, p);
      }}
      onCancel={() => {
        setAsked(null);
        setError(null);
      }}
    />
  );
  const problem = !asked && error && (
    <p className="azu-error" role="alert">
      {error}
    </p>
  );

  if (!status.enabled) {
    if (!agentAccess) return <PlusAsk what="agents" />;
    return (
      <>
        <p className="azu-muted">
          Let an assistant such as Claude on this PC read and change your tasks, habits, projects
          and notes while Questline is open. Off until you turn it on.
        </p>
        {passwordAsk || (
          <button
            type="button"
            className="azu-outline-button"
            disabled={busy}
            onClick={() => {
              widen('Turn on', (p) => agents.setEnabled(true, password(p)));
            }}
          >
            Turn on
          </button>
        )}
        {problem}
      </>
    );
  }

  return (
    <>
      {agentAccess ? (
        <p className="azu-muted">
          Assistants you connect can use this profile while Questline is open and unlocked. What
          they read is sent to that assistant&apos;s provider.
        </p>
      ) : (
        <PlusAsk what="agentsPaused" />
      )}
      {status.problem && (
        <p className="azu-error" role="alert">
          {status.problem}
        </p>
      )}
      <ul className="azu-list">
        {status.connections.map((c) => (
          <li key={c.id} className="azu-agent">
            <div className="azu-inline">
              <span className="azu-grow">
                <strong>{c.name}</strong>
                <span className="azu-muted"> · last used {when(c.lastUsedMs)}</span>
              </span>
              <button
                type="button"
                className="azu-text-button azu-danger"
                aria-label={`Revoke ${c.name}`}
                onClick={() => {
                  void confirm({
                    title: `Revoke ${c.name}?`,
                    message: 'It loses access at once. Connecting it again needs a new token.',
                    confirmLabel: 'Revoke',
                  }).then((yes) => {
                    if (yes) perform(() => agents.revoke(c.id), '');
                  });
                }}
              >
                Revoke
              </button>
            </div>
            <label className="azu-field">
              <span>Allowed for {c.name}</span>
              <LevelSelect
                value={c.level}
                onChange={(level) => {
                  const rank = (l: AgentLevel) => LEVELS.findIndex(([v]) => v === l);
                  const run: Asked['run'] = (p) =>
                    agents.setLevel(c.id, level, rank(level) > rank(c.level) ? password(p) : null);
                  if (rank(level) > rank(c.level)) widen('Change access', run);
                  else perform(run, '');
                }}
              />
            </label>
          </li>
        ))}
      </ul>
      {passwordAsk}
      {problem}
      {token ? (
        <Setup
          agents={agents}
          exePath={status.exePath}
          token={token}
          onDone={() => {
            setToken(null);
          }}
        />
      ) : (
        !asked &&
        agentAccess && (
          <AddConnection
            first={status.connections.length === 0}
            busy={busy}
            onAdd={(name, level) => {
              widen('Add connection', async (p) => {
                const r = await agents.add(name, level, password(p));
                if (r.ok) setToken(r.value.token);
                return r;
              });
            }}
          />
        )
      )}
      <Activity status={status} />
      <button
        type="button"
        className="azu-text-button azu-danger"
        onClick={() => {
          setToken(null);
          setAsked(null);
          perform(() => agents.setEnabled(false, null), '');
        }}
      >
        Turn off assistant access
      </button>
    </>
  );
}

function LevelSelect({
  value,
  onChange,
}: {
  readonly value: AgentLevel;
  readonly onChange: (level: AgentLevel) => void;
}) {
  return (
    <select
      className="azu-input"
      value={value}
      onChange={(e) => {
        const next = LEVELS.find(([v]) => v === e.target.value);
        if (next) onChange(next[0]);
      }}
    >
      {LEVELS.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

function AddConnection({
  first,
  busy,
  onAdd,
}: {
  readonly first: boolean;
  readonly busy: boolean;
  readonly onAdd: (name: string, level: AgentLevel) => void;
}) {
  const [name, setName] = useState(first ? 'Claude' : '');
  const [level, setLevel] = useState<AgentLevel>('edit');
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!busy && name.trim() !== '') onAdd(name.trim(), level);
  };
  return (
    <form className="azu-form" onSubmit={submit}>
      <h3 className="azu-subtitle">New connection</h3>
      <label className="azu-field">
        <span>Name</span>
        <input
          className="azu-input"
          value={name}
          maxLength={40}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
      </label>
      <label className="azu-field">
        <span>Allowed to</span>
        <LevelSelect value={level} onChange={setLevel} />
      </label>
      <button type="submit" className="azu-button" disabled={busy || name.trim() === ''}>
        Add connection
      </button>
    </form>
  );
}

function CopyBlock({ label, text }: { readonly label: string; readonly text: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="azu-field">
      <textarea
        className="azu-input azu-mono azu-agent-text"
        aria-label={label}
        readOnly
        rows={text.includes('\n') ? 8 : 3}
        value={text}
        onFocus={(e) => {
          e.target.select();
        }}
      />
      <button
        type="button"
        className="azu-outline-button"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => {
              setState('copied');
            },
            () => {
              setState('failed');
            },
          );
        }}
      >
        {state === 'copied' ? 'Copied' : `Copy ${label}`}
      </button>
      {state === 'failed' && (
        <p className="azu-error" role="alert">
          Could not copy. Select the text and press Ctrl+C.
        </p>
      )}
    </div>
  );
}

/** Shown once, right after a connection is made: the token cannot be read again. */
function Setup({
  agents,
  exePath,
  token,
  onDone,
}: {
  readonly agents: AgentsApi;
  readonly exePath: string;
  readonly token: string;
  readonly onDone: () => void;
}) {
  const [saved, setSaved] = useState<string | null>(null);
  return (
    <div className="azu-agent-setup" role="group" aria-labelledby="azu-agent-setup-title">
      <h3 id="azu-agent-setup-title" className="azu-subtitle">
        Set up your assistant
      </h3>
      <p className="azu-muted">
        Shown only now. The key below is like a password for your Questline data: your assistant
        keeps it in a plain settings file on this PC. If in doubt, revoke the connection here.
      </p>
      <h4>Claude Code</h4>
      <ol>
        <li>Copy the command.</li>
        <li>Paste it into a terminal window and press Enter.</li>
        <li>Start Claude Code and say: add a task to buy milk.</li>
      </ol>
      <CopyBlock label="command" text={claudeCodeCommand(exePath, token)} />
      <h4>Claude Desktop</h4>
      <ol>
        <li>Save the extension file, then double-click it and choose Install.</li>
        <li>Copy the key and paste it where Claude asks for the connection token.</li>
        <li>Start a new chat and say: add a task to buy milk.</li>
      </ol>
      <button
        type="button"
        className="azu-outline-button"
        onClick={() => {
          void agents.saveBundle().then((r) => {
            if (!r.ok) setSaved(r.message);
            else if (r.value) setSaved('Extension file saved.');
          });
        }}
      >
        Save Claude Desktop extension
      </button>
      {saved && (
        <p className="azu-muted" role="status">
          {saved}
        </p>
      )}
      <CopyBlock label="key" text={token} />
      <details>
        <summary>Set up by editing the configuration instead</summary>
        <p className="azu-muted">
          In Claude Desktop open Settings, Developer, Edit Config. Add the text below, save, then
          quit Claude Desktop completely and open it again. If the file already lists other servers,
          add only the &quot;questline&quot; entry.
        </p>
        <CopyBlock label="configuration" text={claudeDesktopConfig(exePath, token)} />
      </details>
      <p className="azu-muted">
        Claude on the web or on your phone cannot reach this PC. Keep Questline open while the
        assistant works.
      </p>
      <button type="button" className="azu-button" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

function Activity({ status }: { readonly status: AgentStatus }) {
  if (status.activity.length === 0) return null;
  return (
    <details>
      <summary>Recent activity</summary>
      <ul className="azu-list">
        {status.activity.slice(0, 15).map((a, i) => (
          <li key={`${a.atMs}-${i}`} className="azu-muted">
            {when(a.atMs)} · {a.connection} · {a.tool.replaceAll('_', ' ')}
            {ENDED[a.outcome]}
          </li>
        ))}
      </ul>
    </details>
  );
}
