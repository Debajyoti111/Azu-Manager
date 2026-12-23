import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { describeSchedule, type Milestone, type Steps, type Task } from '@azu/core';
import { useComplete } from '../components/complete.js';
import { Icon } from '../components/Icon.js';
import { Menu } from '../components/Menu.js';
import { useApp } from '../context.js';
import { sparkBurst } from '../effects.js';
import { tick } from '../haptics.js';
import { useNav } from '../navigation.js';

type Stage = 'pending' | 'in_progress' | 'completed';
const COLUMNS: readonly { readonly stage: Stage; readonly label: string }[] = [
  { stage: 'pending', label: 'To do' },
  { stage: 'in_progress', label: 'Doing' },
  { stage: 'completed', label: 'Done' },
];
const stageOf = (t: Task): Stage =>
  t.status === 'completed' || t.status === 'in_progress' ? t.status : 'pending';

/** How many finished cards show before "Show all". */
const DONE_SHOWN = 12;
/** A finger holds this long to lift a card; moving earlier scrolls. */
const HOLD_MS = 280;
const HOLD_SLOP_PX = 8;
const MOUSE_SLOP_PX = 5;
/** This close to the edge the board scrolls along. */
const EDGE_PX = 48;
const EDGE_STEP_PX = 10;

interface Drag {
  readonly task: Task;
  readonly card: HTMLElement;
  readonly pointer: number;
  readonly x: number;
  readonly y: number;
  lastX: number;
  lastY: number;
  ghost: HTMLElement | null;
  hold: ReturnType<typeof setTimeout> | undefined;
  frame: number;
}

/** The project's tasks in three columns. Cards are dragged, or moved with their own menu. */
export function Board({
  tasks,
  steps,
  milestones,
  onAdd,
}: {
  readonly tasks: readonly Task[];
  readonly steps: Readonly<Record<string, Steps>>;
  readonly milestones: readonly Milestone[];
  readonly onAdd: () => void;
}) {
  const { refresh } = useApp();
  const nav = useNav();
  const complete = useComplete();
  const board = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [lifted, setLifted] = useState<string | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [allDone, setAllDone] = useState(false);
  const dragged = useRef(false);

  const move = (task: Task, stage: Stage, from: Element) => {
    if (stageOf(task) === stage) return;
    if (stage === 'completed') tick();
    const box = from.isConnected ? from : null;
    void complete(task, stage).then((moved) => {
      if (!moved) return;
      if (stage === 'completed' && box) sparkBurst(box);
      setLanded(task.id);
      setSaid(`${task.title}: ${COLUMNS.find((c) => c.stage === stage)?.label ?? ''}`);
      refresh();
    });
  };

  const stop = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    clearTimeout(d.hold);
    cancelAnimationFrame(d.frame);
    d.ghost?.remove();
    setLifted(null);
    setOver(null);
  };
  useEffect(() => stop, []);

  // Once a card is lifted the finger moves the card, not the page. React listens passively.
  useEffect(() => {
    const el = board.current;
    if (!el) return;
    const hold = (e: TouchEvent) => {
      if (drag.current?.ghost) e.preventDefault();
    };
    el.addEventListener('touchmove', hold, { passive: false });
    return () => {
      el.removeEventListener('touchmove', hold);
    };
  }, []);

  const columnAt = (x: number, y: number): Stage | null => {
    for (const c of board.current?.querySelectorAll<HTMLElement>('[data-stage]') ?? []) {
      const b = c.getBoundingClientRect();
      if (x >= b.left && x <= b.right && y >= b.top - 80) return c.dataset['stage'] as Stage;
    }
    return null;
  };

  const lift = () => {
    const d = drag.current;
    if (!d || d.ghost) return;
    const b = d.card.getBoundingClientRect();
    const ghost = d.card.cloneNode(true) as HTMLElement;
    ghost.classList.add('azu-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.width = `${String(b.width)}px`;
    ghost.style.left = `${String(b.left)}px`;
    ghost.style.top = `${String(b.top)}px`;
    document.body.append(ghost);
    d.ghost = ghost;
    dragged.current = true;
    d.card.setPointerCapture(d.pointer);
    tick();
    setLifted(d.task.id);
    setOver(stageOf(d.task));
    const follow = () => {
      if (drag.current !== d) return;
      ghost.style.transform = `translate(${String(d.lastX - d.x)}px, ${String(d.lastY - d.y)}px) rotate(2deg)`;
      const el = board.current;
      if (el) {
        const box = el.getBoundingClientRect();
        if (d.lastX > Math.min(box.right, innerWidth) - EDGE_PX) el.scrollLeft += EDGE_STEP_PX;
        else if (d.lastX < Math.max(box.left, 0) + EDGE_PX) el.scrollLeft -= EDGE_STEP_PX;
      }
      setOver(columnAt(d.lastX, d.lastY));
      d.frame = requestAnimationFrame(follow);
    };
    d.frame = requestAnimationFrame(follow);
  };

  const handlers = (task: Task) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      dragged.current = false;
      if (
        e.button !== 0 ||
        drag.current ||
        (e.target as Element).closest('.azu-actions-menu, .azu-menu')
      )
        return;
      drag.current = {
        task,
        card: e.currentTarget,
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        ghost: null,
        hold: e.pointerType === 'mouse' ? undefined : setTimeout(lift, HOLD_MS),
        frame: 0,
      };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.pointer !== e.pointerId) return;
      d.lastX = e.clientX;
      d.lastY = e.clientY;
      if (d.ghost) return;
      const far = Math.hypot(e.clientX - d.x, e.clientY - d.y);
      if (e.pointerType === 'mouse') {
        if (far > MOUSE_SLOP_PX) lift();
      } else if (far > HOLD_SLOP_PX) stop();
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const d = drag.current;
      const to = d?.ghost ? columnAt(e.clientX, e.clientY) : null;
      const from = d?.ghost;
      if (to && from) move(task, to, from);
      stop();
    },
    onPointerCancel: stop,
    // The long press that lifts a card must not also open the system's menu.
    onContextMenu: (e: { preventDefault: () => void }) => {
      if (drag.current) e.preventDefault();
    },
    onClickCapture: (e: { preventDefault: () => void; stopPropagation: () => void }) => {
      if (!dragged.current) return;
      dragged.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  });

  return (
    <div ref={board} className={`azu-board${lifted ? ' is-dragging' : ''}`}>
      <p className="azu-sr" role="status">
        {said}
      </p>
      {COLUMNS.map(({ stage, label }) => {
        const own = tasks.filter((t) => stageOf(t) === stage);
        const shown = stage === 'completed' && !allDone ? own.slice(0, DONE_SHOWN) : own;
        return (
          <section
            key={stage}
            data-stage={stage}
            className={`azu-column${over === stage ? ' is-over' : ''}`}
            aria-label={label}
          >
            <h2>
              <span className="azu-diamond" aria-hidden="true" />
              {label} <span className="azu-muted">{own.length}</span>
            </h2>
            <ul className="azu-list">
              {shown.map((t) => {
                const s = steps[t.id];
                const m = milestones.find((x) => x.id === t.milestoneId);
                return (
                  <li
                    key={t.id}
                    className={`azu-card azu-board-card${lifted === t.id ? ' is-lifted' : ''}${landed === t.id ? ' is-landed' : ''}`}
                    {...handlers(t)}
                  >
                    <button
                      type="button"
                      className="azu-board-open"
                      onClick={() => {
                        nav.open({ kind: 'editor', taskId: t.id });
                      }}
                    >
                      <span className="azu-board-title">{t.title}</span>
                      <span className="azu-board-foot">
                        {m && (
                          <span className="azu-note-project">
                            <span className="azu-diamond" aria-hidden="true" />
                            <span>{m.shortName}</span>
                          </span>
                        )}
                        {t.schedule.horizon !== 'unscheduled' && (
                          <span>{describeSchedule(t.schedule)}</span>
                        )}
                        {s && s.total > 0 && (
                          <span>
                            {s.done}/{s.total} steps
                          </span>
                        )}
                      </span>
                    </button>
                    <Menu
                      label={`Move ${t.title}`}
                      items={COLUMNS.filter((c) => c.stage !== stage).map((c) => ({
                        label: `Move to ${c.label}`,
                        icon: c.stage === 'completed' ? 'check' : 'next',
                        run: () => {
                          if (board.current) move(t, c.stage, board.current);
                        },
                      }))}
                    />
                  </li>
                );
              })}
            </ul>
            {shown.length < own.length && (
              <button
                type="button"
                className="azu-text-button"
                onClick={() => {
                  setAllDone(true);
                }}
              >
                Show all {own.length}
              </button>
            )}
            {stage === 'pending' && (
              <button type="button" className="azu-text-button azu-add-line" onClick={onAdd}>
                <Icon name="plus" />
                Add task
              </button>
            )}
            {own.length === 0 && stage !== 'pending' && (
              <p className="azu-column-empty azu-muted">
                {stage === 'in_progress' ? 'Drag a card here when you start.' : 'Nothing yet.'}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
