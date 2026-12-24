import { useEffect, useRef, useState } from 'react';
import { type Ink, type InkStroke } from '@azu/core';
import type { HandwritingApi } from '../api.js';
import { PlusAsk } from '../plus/PlusAsk.js';
import { useLimits } from '../plus/use-plus.js';
import { InkSurface } from './InkSurface.js';
import { NOT_READY, prepareReading, readInk } from './read.js';

/** A pause this long means that the word or the line is finished. */
const PAUSE_MS = 900;

interface Props {
  readonly handwriting: HandwritingApi;
  readonly onText: (text: string) => void;
}

/** A strip to write on; what is written there becomes ordinary text and the strip clears. */
export function PenToText(props: Props) {
  return useLimits().handwritingToText ? <Strip {...props} /> : <PlusAsk what="handwriting" />;
}

function Strip({ handwriting, onText }: Props) {
  const [ready, setReady] = useState<'preparing' | 'ready' | 'failed'>('preparing');
  const [tries, setTries] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  // Taller on a phone, where the same paper is much smaller.
  const [height] = useState(() =>
    typeof matchMedia === 'function' && matchMedia('(min-width: 600px)').matches ? 260 : 460,
  );
  const [strokes, setStrokes] = useState<readonly InkStroke[]>([]);
  const waiting = useRef(strokes);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reading = useRef(false);
  const give = useRef(onText);
  useEffect(() => {
    give.current = onText;
  });

  useEffect(() => {
    let live = true;
    prepareReading(handwriting).then(
      () => {
        if (live) setReady('ready');
      },
      () => {
        if (live) setReady('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [handwriting, tries]);

  const change = (next: readonly InkStroke[]) => {
    waiting.current = next;
    setStrokes(next);
  };
  const read = useRef(async () => {
    const taken = waiting.current;
    if (taken.length === 0 || reading.current) return;
    reading.current = true;
    try {
      const text = (await readInk(handwriting, taken)).join(' ');
      setProblem(text === '' ? 'That could not be read. Try writing it larger.' : null);
      if (text !== '') give.current(text);
      // What was written meanwhile waits for its own turn.
      change(waiting.current.filter((s) => !taken.includes(s)));
    } catch {
      setProblem('That could not be read. Lift the pen and write a little more to try again.');
    } finally {
      reading.current = false;
      if (waiting.current.some((s) => !taken.includes(s))) later();
    }
  });
  const later = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void read.current(), PAUSE_MS);
  };
  // Closing the strip straight after the last word still gives that word.
  useEffect(() => {
    const last = read.current;
    return () => {
      clearTimeout(timer.current);
      void last();
    };
  }, []);

  if (ready !== 'ready')
    return (
      <div className="azu-pen-strip">
        {ready === 'preparing' ? (
          <p className="azu-muted" role="status">
            Getting ready to read your handwriting. The first time this downloads about 20 MB.
          </p>
        ) : (
          <>
            <p className="azu-error" role="alert">
              {NOT_READY}
            </p>
            <button
              type="button"
              className="azu-outline-button"
              onClick={() => {
                setReady('preparing');
                setTries(tries + 1);
              }}
            >
              Try again
            </button>
          </>
        )}
      </div>
    );
  const ink: Ink = { paper: 'plain', height, strokes };
  return (
    <div className="azu-pen-strip">
      <InkSurface
        ink={ink}
        tool="pen"
        colour={1}
        width={7}
        finger
        label="Write here with the pen. It becomes text."
        onStrokes={(next) => {
          change(next);
          later();
          return true;
        }}
      />
      {problem ? (
        <p className="azu-error" role="alert">
          {problem}
        </p>
      ) : (
        <p className="azu-muted">
          {strokes.length === 0 ? 'Write here. It turns into text when you pause.' : 'Reading…'}
        </p>
      )}
    </div>
  );
}
