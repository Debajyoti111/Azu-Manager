import type { PlusApi, PlusView } from '../api.js';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { useNav } from '../navigation.js';
import { PlusMark } from './PlusAsk.js';
import { dayText } from './PlusScreen.js';
import { usePlus } from './use-plus.js';

function line({ state, fromPhone, pretend }: PlusView): string {
  if (fromPhone && pretend && state.kind === 'plus')
    return 'On for a test, with a pretend purchase';
  switch (state.kind) {
    case 'plus':
      return 'Yours for life';
    case 'grace':
      return `Your purchase is gone from ${fromPhone ? 'your Google account' : 'Google Play'}. Plus stays on until ${dayText(state.untilUtc)}.`;
    case 'free':
      return 'Every avatar and frame, projects without a limit, online sync';
  }
}

/** The way to Questline Plus from the profile. */
export function PlusCard() {
  const nav = useNav();
  const view = usePlus();
  if (!view) return null;
  return (
    <button
      type="button"
      className={`azu-card azu-plus-card${view.state.kind === 'plus' ? ' is-mine' : ''}`}
      onClick={() => {
        nav.open({ kind: 'plus' });
      }}
    >
      <PlusMark />
      <span>
        <strong>Questline Plus</strong>
        <span className="azu-muted">{line(view)}</span>
      </span>
      <Icon name="next" />
    </button>
  );
}

/** The Experimental build only: use the app as if Plus were on sale, without paying. */
export function PlusTryOutSection() {
  const { plus } = useApp().api;
  // Draws again when a pretended purchase changes something.
  usePlus();
  return plus?.tryOut ? <TryOut plus={plus} /> : null;
}

function TryOut({ plus }: { readonly plus: PlusApi }) {
  const { refresh } = useApp();
  const nav = useNav();
  const t = plus.tryOut;
  if (!t) return null;
  const become = (who: 'free' | 'ended' | 'lapsed') => () => {
    t.become(who);
    refresh();
  };
  return (
    <section className="azu-group" aria-labelledby="azu-try-plus">
      <h2 id="azu-try-plus" className="azu-group-title">
        Try Questline Plus
      </h2>
      <label className="azu-toggle-row">
        <span>
          Preview the paid version
          <small className="azu-muted">
            Everything is open in this build. This shows how the paid one works, with pretend
            payments.
          </small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={t.on}
          onChange={(e) => {
            t.set(e.target.checked);
            refresh();
          }}
        />
      </label>
      {t.on && (
        <div className="azu-form">
          <button
            type="button"
            className="azu-outline-button"
            onClick={() => {
              nav.open({ kind: 'plus' });
            }}
          >
            Open the Plus screen
          </button>
          <p className="azu-muted">See the app as someone:</p>
          <div className="azu-chips azu-plus-who">
            <button type="button" className="azu-chip" onClick={become('free')}>
              On the free version
            </button>
            <button type="button" className="azu-chip" onClick={become('ended')}>
              Refunded today
            </button>
            <button type="button" className="azu-chip" onClick={become('lapsed')}>
              Refunded last week
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
