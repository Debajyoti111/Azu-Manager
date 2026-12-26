import { useState } from 'react';
import type { AccountResult, PlusApi, PlusLinkApi, PlusView } from '../api.js';
import { useApp } from '../context.js';
import { usePlus } from './use-plus.js';

type Busy = 'connect' | 'again' | 'disconnect';

/** In Settings: the same as on the Plus screen, where people look for a sign-in. */
export function PlusLinkSection() {
  const { plus } = useApp().api;
  const view = usePlus();
  return plus && view ? <PlusLink plus={plus} view={view} /> : null;
}

/**
 * Plus on Windows: the phone leaves its receipt in a Google account, and the PC signs in to the
 * same one. Nothing here touches online sync.
 */
export function PlusLink({ plus, view }: { readonly plus: PlusApi; readonly view: PlusView }) {
  const { link } = plus;
  const member = view.state.kind === 'plus';
  if (!link) return null;
  // The phone has something to send only while it has Plus.
  if (!view.fromPhone && (!member || !view.link)) return null;
  return (
    <section
      className="azu-group"
      aria-label={view.fromPhone ? 'Already have Plus?' : 'Use Plus on Windows'}
    >
      <h2 className="azu-group-title">
        {!view.fromPhone
          ? 'Use Plus on Windows'
          : member
            ? 'Plus on this PC'
            : 'Already have Plus?'}
      </h2>
      <Link link={link} view={view} member={member} />
    </section>
  );
}

function Link({
  link,
  view,
  member,
}: {
  readonly link: PlusLinkApi;
  readonly view: PlusView;
  readonly member: boolean;
}) {
  const { refresh } = useApp();
  const [busy, setBusy] = useState<Busy | null>(null);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const pc = view.fromPhone;
  const account = view.link?.account ?? null;

  const run =
    (what: Busy, f: () => Promise<AccountResult & { readonly value?: boolean }>) => () => {
      setBusy(what);
      setSaid(null);
      void f().then((r) => {
        setBusy(null);
        refresh();
        if (!r.ok) setSaid(r.code === 'cancelled' ? null : { text: r.message, bad: true });
        else if (what === 'again' && r.value)
          setSaid({ text: pc ? 'Plus is on.' : 'Sent.', bad: false });
      });
    };
  const connect = run('connect', () => link.connect());
  const again = run('again', () => link.again());
  const disconnect = run('disconnect', () => link.disconnect());

  if (!view.link)
    return <p className="azu-muted">This build of Questline cannot sign in to Google.</p>;

  return (
    <div className="azu-form">
      <p className="azu-muted">{explain(view, member, account)}</p>
      {view.pretend && (pc ? member : true) && (
        <p className="azu-callout" role="note">
          {pc
            ? 'Test only: this is a pretend purchase from your phone.'
            : 'Test only: this pretend purchase works in the Experimental build for Windows. Turn on “Preview the paid version” in Settings there first.'}
        </p>
      )}
      {busy === 'connect' ? (
        <div className="azu-inline azu-plus-link">
          <p role="status">
            {pc ? 'Finish signing in in your browser.' : 'Waiting for your Google account…'}
          </p>
          <button
            type="button"
            className="azu-text-button"
            onClick={() => {
              link.cancel();
            }}
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="azu-inline azu-plus-link">
          {account === null ? (
            <button
              type="button"
              className="azu-outline-button"
              disabled={busy !== null}
              onClick={connect}
            >
              {pc ? 'Sign in with Google' : 'Choose Google account'}
            </button>
          ) : (
            <>
              {(!pc || !member || view.pretend) && (
                <button
                  type="button"
                  className="azu-outline-button"
                  disabled={busy !== null}
                  onClick={again}
                >
                  {pc ? 'Check again' : 'Send again'}
                </button>
              )}
              <button
                type="button"
                className="azu-text-button"
                disabled={busy !== null}
                onClick={connect}
              >
                Use another account
              </button>
              <button
                type="button"
                className="azu-text-button"
                disabled={busy !== null}
                onClick={disconnect}
              >
                {pc ? 'Sign out' : 'Stop'}
              </button>
            </>
          )}
        </div>
      )}
      {said && (
        <p className={said.bad ? 'azu-error' : 'azu-muted'} role={said.bad ? 'alert' : 'status'}>
          {said.text}
        </p>
      )}
    </div>
  );
}

function explain(view: PlusView, member: boolean, account: string | null): string {
  if (!view.fromPhone && !view.pretend)
    return account === null
      ? 'For Questline from the Microsoft Store: choose the Google account you bought Plus with, then sign in to the same account there. The Windows app from our website has everything already. This is separate from online sync.'
      : `Plus is ready for Questline from the Microsoft Store. Sign in there with ${account}.`;
  if (!view.fromPhone)
    return account === null
      ? 'Choose the Google account you bought Plus with. Then sign in to the same account in Questline for Windows. This is separate from online sync.'
      : `Plus is ready for Windows. In Questline for Windows, sign in with ${account}.`;
  if (account === null)
    return 'Sign in with the Google account you bought Plus with. First, on your phone, open Questline Plus and choose “Use Plus on Windows”. This is separate from online sync.';
  return member
    ? `Signed in as ${account}.`
    : `Signed in as ${account}, but there is no Plus here yet. On your phone, open Questline Plus, choose “Use Plus on Windows” and pick this account. Then check again.`;
}
