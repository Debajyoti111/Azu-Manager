import { useEffect, useState, type SyntheticEvent } from 'react';
import type { CloudProject, CloudSyncApi, CloudView } from '../api.js';
import { useConfirm } from '../components/Confirm.js';
import { useApp } from '../context.js';
import { useLimits } from '../plus/use-plus.js';
import { providerName, useCloudView } from './cloud-view.js';
import { PasswordFirst } from './PasswordFirst.js';
import {
  fromFirebaseConfig,
  isSecretKey,
  readProject,
  SECRET_KEY_WARNING,
  type ProjectDraft,
} from './project-fields.js';

/** Settings → Developer options: a Supabase or Firebase project of one's own as storage. */
export function DeveloperSection() {
  const { api } = useApp();
  return api.cloud ? <DeveloperPanel cloud={api.cloud} /> : null;
}

function DeveloperPanel({ cloud }: { readonly cloud: CloudSyncApi }) {
  const { api } = useApp();
  const confirm = useConfirm();
  const { cloudSync } = useLimits();
  const view = useCloudView(cloud);
  const [on, setOn] = useState(() => api.developerOptions());
  if (view.state === 'loading' || view.state === 'unavailable') return null;
  const set = (next: boolean) => {
    api.setDeveloperOptions(next);
    setOn(next);
  };
  const toggle = async (next: boolean) => {
    if (
      !next ||
      (await confirm({
        title: 'Turn on Developer options?',
        message:
          'They are for people who run their own Supabase or Firebase project. Google Drive sync does not need them.',
        confirmLabel: 'Turn on',
        harmless: true,
      }))
    )
      set(next);
  };
  return (
    <section className="azu-group" aria-labelledby="azu-developer">
      <h2 id="azu-developer" className="azu-group-title">
        Developer options
      </h2>
      <label className="azu-toggle-row">
        <span>
          Use my own online storage
          <small className="azu-muted">Supabase or Firebase, for advanced users</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          onChange={(e) => {
            void toggle(e.target.checked);
          }}
        />
      </label>
      {on && !cloudSync ? (
        <p className="azu-muted">Syncing with your own storage comes with Questline Plus.</p>
      ) : on ? (
        <ProjectForm
          key={view.project ? JSON.stringify(view.project) : 'none'}
          cloud={cloud}
          view={view}
        />
      ) : (
        // The switch only hides the form: a storage in use keeps syncing.
        view.project &&
        view.state === 'ready' &&
        cloudSync && (
          <p className="azu-muted">
            Still syncing with {providerName(view.provider)}. To stop, use Disconnect in the sync
            section above.
          </p>
        )
      )}
    </section>
  );
}

function inUse(view: CloudView): string {
  if (view.state !== 'ready' && view.state !== 'setup' && view.state !== 'signin_needed')
    return 'No online storage in use.';
  const p = view.project;
  const detail = !p
    ? ''
    : p.provider === 'supabase'
      ? ` (${p.url.replace('https://', '')})`
      : ` (${p.projectId})`;
  const name = `${providerName(view.provider)}${detail}`;
  return view.state === 'signin_needed'
    ? `Linked: ${name}. Sign in below to finish.`
    : `In use: ${name}`;
}

function draftOf(p: CloudProject | null | undefined): ProjectDraft {
  return {
    provider: p?.provider ?? 'supabase',
    url: p?.provider === 'supabase' ? p.url : '',
    key: p?.provider === 'supabase' ? p.key : '',
    apiKey: p?.provider === 'firebase' ? p.apiKey : '',
    projectId: p?.provider === 'firebase' ? p.projectId : '',
  };
}

function ProjectForm({ cloud, view }: { readonly cloud: CloudSyncApi; readonly view: CloudView }) {
  const { api, refresh } = useApp();
  const [draft, setDraft] = useState(() => draftOf(view.project));
  const [email, setEmail] = useState(view.state === 'signin_needed' ? view.account : '');
  const [secret, setSecret] = useState('');
  const [create, setCreate] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [setup, setSetup] = useState<{ sql: string; rules: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const supabase = draft.provider === 'supabase';
  const name = providerName(draft.provider);

  // Fetched ahead of the tap: copying must happen directly in the click.
  useEffect(() => {
    let live = true;
    void cloud.setupText().then((r) => {
      if (live && r.ok) setSetup(r.value);
    });
    return () => {
      live = false;
    };
  }, [cloud]);

  const set = (patch: Partial<ProjectDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setError(null);
    setDone(null);
    setSent(false);
    setCopied(false);
  };
  const field = (label: string, value: string, change: (v: string) => void, type = 'text') => (
    <label className="azu-field">
      <span>{label}</span>
      <input
        type={type}
        className="azu-input"
        autoComplete={type === 'password' ? 'current-password' : 'off'}
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        onChange={(e) => {
          change(e.target.value);
        }}
      />
    </label>
  );

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const project = readProject(draft);
    setDone(null);
    if (typeof project === 'string') {
      setError(project);
      return;
    }
    if (!email.includes('@')) {
      setError('Enter your email address.');
      return;
    }
    setError(null);
    setBusy(true);
    if (supabase && !sent) {
      void cloud.sendCode(project, email).then((r) => {
        setBusy(false);
        if (r.ok) setSent(true);
        else setError(r.message);
      });
      return;
    }
    void cloud.connectProject(project, email, secret, create).then((r) => {
      setBusy(false);
      setSecret('');
      refresh();
      if (!r.ok) {
        setError(r.message);
        return;
      }
      setSent(false);
      setDone(
        r.value.move
          ? `Signed in to ${name}. Choose what to do in the sync section above.`
          : `Signed in to ${name}. The access rules passed the check. Sync continues in the section above.`,
      );
    });
  };

  return (
    <form className="azu-form" onSubmit={submit} noValidate>
      <p className="azu-muted">
        Sync through your own Supabase or Firebase project instead of Google Drive. Your data is
        encrypted before it leaves. Only one storage is used at a time.
      </p>
      <p className="azu-lead">{inUse(view)}</p>
      {!api.profile().hasPassword ? (
        <PasswordFirst why="Set a password for this profile first." />
      ) : (
        <>
          <label className="azu-field">
            <span>Provider</span>
            <select
              className="azu-input"
              value={draft.provider}
              disabled={view.state === 'signin_needed'}
              onChange={(e) => {
                set({ provider: e.target.value === 'firebase' ? 'firebase' : 'supabase' });
              }}
            >
              <option value="supabase">Supabase</option>
              <option value="firebase">Firebase</option>
            </select>
          </label>
          <ol className="azu-muted azu-steps">
            {supabase ? (
              <>
                <li>Create a project at supabase.com.</li>
                <li>Open SQL Editor, paste the setup SQL, and run it.</li>
                <li>Copy the project URL and the publishable key from Project Settings.</li>
              </>
            ) : (
              <>
                <li>Create a project at console.firebase.google.com.</li>
                <li>Authentication: enable Email/Password.</li>
                <li>Firestore: create a database, then paste the rules and publish.</li>
                <li>Copy the API key and project ID from Project settings.</li>
              </>
            )}
          </ol>
          <button
            type="button"
            className="azu-outline-button"
            disabled={!setup}
            onClick={() => {
              if (!setup) return;
              void navigator.clipboard.writeText(supabase ? setup.sql : setup.rules).then(
                () => {
                  setCopied(true);
                },
                () => {
                  setError('Copying failed. The same text is in docs/BYO_STORAGE.md.');
                },
              );
            }}
          >
            {copied ? 'Copied' : supabase ? 'Copy setup SQL' : 'Copy Firestore rules'}
          </button>

          {supabase ? (
            <>
              {field('Project URL', draft.url, (url) => {
                set({ url });
              })}
              {field('Publishable key', draft.key, (key) => {
                if (isSecretKey(key)) {
                  set({ key: '' });
                  setError(SECRET_KEY_WARNING);
                } else set({ key });
              })}
            </>
          ) : (
            <>
              <label className="azu-field">
                <span>Paste firebaseConfig (optional)</span>
                <textarea
                  className="azu-input azu-mono"
                  rows={2}
                  spellCheck={false}
                  onChange={(e) => {
                    set(fromFirebaseConfig(e.target.value));
                  }}
                />
              </label>
              {field('API key', draft.apiKey, (apiKey) => {
                set({ apiKey });
              })}
              {field('Project ID', draft.projectId, (projectId) => {
                set({ projectId });
              })}
            </>
          )}
          {field(
            'Email',
            email,
            (v) => {
              setEmail(v);
              setSent(false);
            },
            'email',
          )}
          {supabase &&
            sent &&
            field('Code from the email, or paste the sign-in link', secret, setSecret)}
          {!supabase && (
            <>
              {field('Password for this Firebase account', secret, setSecret, 'password')}
              <label className="azu-toggle-row">
                <span>Create a new account</span>
                <input
                  type="checkbox"
                  checked={create}
                  onChange={(e) => {
                    setCreate(e.target.checked);
                  }}
                />
              </label>
            </>
          )}
          <button
            type="submit"
            className="azu-button"
            disabled={busy || ((!supabase || sent) && secret.trim() === '')}
          >
            {busy ? 'Working…' : supabase && !sent ? 'Email me a code' : 'Sign in and check'}
          </button>
          {sent && (
            <p className="azu-muted" role="status">
              Email sent. It holds a code, or a link: copy the link without opening it and paste it
              here.
            </p>
          )}
        </>
      )}
      {done && (
        <p className="azu-ok" role="status">
          {done}
        </p>
      )}
      {error && (
        <p className="azu-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
