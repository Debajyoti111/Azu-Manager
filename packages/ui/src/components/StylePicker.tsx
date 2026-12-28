import type { UiStyle } from '../api.js';
import { STYLES } from '../looks.js';

/** The styles as small pictures, each in its own colours whatever is applied now. */
export function StylePicker({
  value,
  onPick,
}: {
  readonly value: UiStyle;
  readonly onPick: (style: UiStyle) => void;
}) {
  return (
    <div className="azu-style-cards" role="radiogroup" aria-label="Style">
      {STYLES.map((s) => (
        <button
          key={s.style}
          type="button"
          role="radio"
          aria-checked={value === s.style}
          className={`azu-style-card is-${s.style}`}
          onClick={() => {
            onPick(s.style);
          }}
        >
          <span className="azu-style-sample" aria-hidden="true">
            <span className="azu-style-sample-bar">28</span>
            <span className="azu-style-sample-row is-done" />
            <span className="azu-style-sample-row" />
          </span>
          <strong>{s.name}</strong>
          <span className="azu-muted">{s.text}</span>
        </button>
      ))}
    </div>
  );
}
