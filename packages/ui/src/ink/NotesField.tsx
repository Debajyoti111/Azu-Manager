import { useState } from 'react';
import { Icon } from '../components/Icon.js';
import { useApp } from '../context.js';
import { usePenSeen } from './pen.js';
import { PenToText } from './PenToText.js';

/**
 * The notes of a task: always text. Where the app can read handwriting, tapping the field with
 * a pen, or its pen button, opens a strip whose writing becomes text in the field.
 */
export function NotesField({
  label,
  rows,
  value,
  onChange,
}: {
  readonly label: string;
  readonly rows: number;
  readonly value: string;
  readonly onChange: (text: string) => void;
}) {
  const { handwriting } = useApp().api;
  const pen = usePenSeen();
  const [open, setOpen] = useState(false);
  const roomy = typeof matchMedia === 'function' && matchMedia('(min-width: 600px)').matches;
  return (
    <div className="azu-field">
      <label className="azu-field">
        <span>{label}</span>
        <textarea
          className="azu-input"
          rows={rows}
          value={value}
          onClick={(e) => {
            if (handwriting && (e.nativeEvent as PointerEvent).pointerType === 'pen') setOpen(true);
          }}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      </label>
      {handwriting && (pen || roomy) && (
        <button
          type="button"
          className="azu-tool-choice azu-pen-button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <Icon name="pen" />
          {open ? 'Close the writing strip' : 'Write with a pen'}
        </button>
      )}
      {handwriting && open && (
        <PenToText
          handwriting={handwriting}
          onText={(text) => {
            onChange(value === '' || /\s$/.test(value) ? value + text : `${value} ${text}`);
          }}
        />
      )}
    </div>
  );
}
