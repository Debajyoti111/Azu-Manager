import type { EntityId, ListBlock, RichBlock, Span } from '@azu/core';
import type { ReactNode } from 'react';
import { useApp } from '../context.js';
import { useNav } from '../navigation.js';
import { PictureFigure } from './Picture.js';

function Text({ span }: { readonly span: Span }) {
  const { api } = useApp();
  const { marks } = span;
  let node: ReactNode = span.text
    .split('\n')
    .flatMap((line, i) => (i === 0 ? [line] : [<br key={i} />, line]));
  if (marks.code) node = <code>{node}</code>;
  if (marks.bold) node = <strong>{node}</strong>;
  if (marks.italic) node = <em>{node}</em>;
  if (marks.underline) node = <u>{node}</u>;
  if (marks.strike) node = <s>{node}</s>;
  if (marks.highlight) node = <mark>{node}</mark>;
  if (marks.style) node = <span className={`azu-style-${marks.style}`}>{node}</span>;
  const { link } = marks;
  if (link !== undefined)
    node = (
      <button
        type="button"
        role="link"
        className="azu-rich-link"
        title={link}
        onClick={(e) => {
          e.stopPropagation();
          void api.openLink(link);
        }}
      >
        {node}
      </button>
    );
  return node;
}

const Spans = ({ spans }: { readonly spans: readonly Span[] }) =>
  spans.length === 0 ? <br /> : spans.map((s, i) => <Text key={i} span={s} />);

function List({ list }: { readonly list: ListBlock }) {
  const items = list.items.map((item, i) => (
    <li key={i} className={item.checked ? 'is-done' : undefined}>
      {list.kind === 'check' && (
        <span
          className="azu-check-mark"
          role="img"
          aria-label={item.checked ? 'Done' : 'Not done'}
        />
      )}
      <div>
        <p>
          <Spans spans={item.spans} />
        </p>
        {item.children.map((c, j) => (
          <List key={j} list={c} />
        ))}
      </div>
    </li>
  ));
  return list.kind === 'ordered' ? (
    <ol>{items}</ol>
  ) : (
    <ul className={list.kind === 'check' ? 'azu-checks' : undefined}>{items}</ul>
  );
}

/** A log's text for reading. Plain elements, so a long diary needs no editor to show. */
export function RichView({ blocks }: { readonly blocks: readonly RichBlock[] }) {
  const { api } = useApp();
  const nav = useNav();
  return (
    <div className="azu-rich">
      {blocks.map((b, i) => {
        switch (b.type) {
          case 'paragraph':
            return (
              <p key={i}>
                <Spans spans={b.spans} />
              </p>
            );
          case 'heading': {
            const H = b.level === 1 ? 'h2' : b.level === 2 ? 'h3' : 'h4';
            return (
              <H key={i}>
                <Spans spans={b.spans} />
              </H>
            );
          }
          case 'quote':
            return (
              <blockquote key={i}>
                {b.paragraphs.map((p, j) => (
                  <p key={j}>
                    <Spans spans={p} />
                  </p>
                ))}
              </blockquote>
            );
          case 'code':
            return (
              <pre key={i}>
                <code>{b.text}</code>
              </pre>
            );
          case 'divider':
            return <hr key={i} />;
          case 'picture':
            return (
              <PictureFigure
                key={i}
                api={api}
                source={b.source}
                caption={b.caption}
                onOpen={(id: EntityId) => {
                  nav.open({ kind: 'picture', fileId: id });
                }}
              />
            );
          case 'list':
            return <List key={i} list={b} />;
        }
      })}
    </div>
  );
}
