import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SaveState } from './use-log.js';

/** A text field without a frame that grows with its text. */
export function GrowingText({
  value,
  onChange,
  label,
  placeholder,
  className,
  autoFocus = false,
  onEnter,
}: {
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly className: string;
  readonly autoFocus?: boolean;
  readonly onEnter?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(value);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${String(el.scrollHeight)}px`;
  }, [text]);
  return (
    <textarea
      ref={ref}
      rows={1}
      className={`azu-plain-text ${className}`}
      aria-label={label}
      placeholder={placeholder}
      maxLength={200}
      autoFocus={autoFocus}
      value={text}
      onChange={(e) => {
        const next = e.target.value.replace(/\n/g, ' ');
        setText(next);
        onChange(next);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        onEnter?.();
      }}
    />
  );
}

export function SaveNote({ state }: { readonly state: SaveState }) {
  return (
    <span
      className={`azu-save-state${state.kind === 'failed' ? ' azu-error' : ''}`}
      role={state.kind === 'failed' ? 'alert' : 'status'}
    >
      {state.kind === 'failed'
        ? `Not saved. ${state.message}`
        : state.kind === 'editing'
          ? 'Saving…'
          : state.kind === 'saved'
            ? 'Saved'
            : 'Saves by itself'}
    </span>
  );
}
