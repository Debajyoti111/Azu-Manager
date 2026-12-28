import { useEffect, useState } from 'react';
import {
  blocksToText,
  describeDate,
  hasOwnTitle,
  noteBlocks,
  type Note,
  type ProjectView,
  type Task,
} from '@azu/core';
import type { AzuApi } from '../api.js';
import { useApp } from '../context.js';
import { useNav, type Overlay } from '../navigation.js';
import { Empty, Screen } from '../components/Screen.js';

const DEBOUNCE_MS = 150;
/** Per kind, so a long list of one never hides the others. */
const MOST = 20;

interface Hit {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly open: Overlay;
}
interface Group {
  readonly title: string;
  readonly hits: readonly Hit[];
}

const taskHit = (t: Task): Hit => ({
  id: t.id,
  title: t.title,
  detail:
    t.schedule.kind === 'recurring'
      ? 'Habit'
      : t.status === 'completed'
        ? 'Done'
        : t.schedule.horizon === 'dated'
          ? describeDate(t.schedule.date)
          : 'Task',
  open: { kind: 'editor', taskId: t.id },
});

const projectHit = ({ project, doneTasks, openTasks }: ProjectView): Hit => ({
  id: project.id,
  title: project.title,
  detail: `${String(doneTasks)} of ${String(doneTasks + openTasks)} tasks done`,
  open: { kind: 'project', projectId: project.id },
});

/** A note, a diary, or a page, which opens in its diary. */
function noteHit(n: Note, all: readonly Note[]): Hit {
  if (n.kind === 'page' && n.bookId !== null) {
    const day = n.pageDate === null ? 'Page' : describeDate(n.pageDate);
    const book = all.find((d) => d.id === n.bookId)?.title;
    return {
      id: n.id,
      title: hasOwnTitle(n) ? n.title : day,
      detail: [hasOwnTitle(n) ? day : null, book && `in ${book}`].filter(Boolean).join(' · '),
      open: { kind: 'diary', diaryId: n.bookId, pageId: n.id },
    };
  }
  return n.kind === 'diary'
    ? { id: n.id, title: n.title, detail: 'Diary', open: { kind: 'diary', diaryId: n.id } }
    : { id: n.id, title: n.title, detail: 'Note', open: { kind: 'note', noteId: n.id } };
}

async function findAll(api: AzuApi, text: string): Promise<readonly Group[]> {
  const query = text.trim().toLowerCase();
  if (query === '') return [];
  const [tasks, projects, notes] = await Promise.all([
    api.search(text),
    api.projects(),
    api.notes(),
  ]);
  const has = (s: string) => s.toLowerCase().includes(query);
  return [
    { title: 'Tasks and habits', hits: tasks.map(taskHit) },
    { title: 'Projects', hits: projects.filter((p) => has(p.project.title)).map(projectHit) },
    {
      title: 'Notes and diaries',
      hits: notes
        .filter((n) => has(`${n.title}\n${n.subtitle}\n${blocksToText(noteBlocks(n))}`))
        .map((n) => noteHit(n, notes)),
    },
  ]
    .filter((g) => g.hits.length > 0)
    .map((g) => ({ ...g, hits: g.hits.slice(0, MOST) }));
}

/** One search for everything a person wrote; a result opens where it lives. */
export function SearchScreen() {
  const { api } = useApp();
  const nav = useNav();
  const [text, setText] = useState('');
  const [results, setResults] = useState<{
    readonly text: string;
    readonly groups: readonly Group[];
  } | null>(null);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      findAll(api, text).then(
        (groups) => {
          if (live) setResults(text.trim() ? { text: text.trim(), groups } : null);
        },
        () => undefined,
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, text]);

  return (
    <Screen title="Search" onBack={nav.close}>
      <label className="azu-field azu-search">
        <span className="azu-sr">Search everything</span>
        <input
          className="azu-input"
          type="search"
          placeholder="Tasks, habits, projects, notes"
          autoFocus
          maxLength={200}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
        />
      </label>
      <div aria-live="polite">
        {results?.groups.length === 0 && (
          <Empty icon="search" title={`Nothing matches “${results.text}”`} />
        )}
        {results?.groups.map((g) => (
          <section key={g.title} className="azu-group">
            <h2 className="azu-group-title">{g.title}</h2>
            <ul className="azu-list">
              {g.hits.map((h) => (
                <li key={h.id} className="azu-row">
                  <button
                    type="button"
                    className="azu-row-body azu-row-pad"
                    onClick={() => {
                      nav.open(h.open);
                    }}
                  >
                    <span className="azu-row-title">{h.title}</span>
                    <span className="azu-row-detail">{h.detail}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Screen>
  );
}
