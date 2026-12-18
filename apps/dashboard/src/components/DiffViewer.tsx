import { useId, useMemo, useState } from 'react';

type Line = { text: string; kind: 'context' | 'add' | 'remove' | 'hunk' | 'meta'; before?: number; after?: number };
type File = { path: string; oldPath?: string; lines: Line[]; added: number; removed: number };
type Row = { left?: Line; right?: Line; full?: Line };

function diffPath(header: string) {
  return (header.split('\t')[0] ?? '').trim().replace(/^"|"$/g, '').replace(/^[ab]\//, '');
}

function parseDiff(diff: string): File[] {
  const files: File[] = [];
  let file: File | undefined;
  let before = 0, after = 0, beforeLeft = 0, afterLeft = 0;
  const start = (path: string): File => {
    const value: File = { path, lines: [], added: 0, removed: 0 };
    files.push(value);
    beforeLeft = 0;
    afterLeft = 0;
    return value;
  };
  for (const text of diff.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')) {
    const inHunk = beforeLeft > 0 || afterLeft > 0;
    if (text.startsWith('diff --git ')) {
      file = start(diffPath(/ (b\/.*)$/.exec(text)?.[1] ?? 'Patch'));
    } else if (!inHunk && text.startsWith('--- ')) {
      if (!file || file.oldPath !== undefined) file = start('Patch');
      file.oldPath = diffPath(text.slice(4));
      if (file.oldPath !== '/dev/null') file.path = file.oldPath;
    } else if (!inHunk && text.startsWith('+++ ') && file) {
      const path = diffPath(text.slice(4));
      if (path !== '/dev/null') file.path = path;
    }
    file ??= start('Patch');
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      before = Number(hunk[1]); after = Number(hunk[3]);
      beforeLeft = Number(hunk[2] ?? 1); afterLeft = Number(hunk[4] ?? 1);
      file.lines.push({ text, kind: 'hunk' });
    } else if (inHunk && text.startsWith('+')) {
      file.lines.push({ text, kind: 'add', after: after++ }); file.added++; afterLeft--;
    } else if (inHunk && text.startsWith('-')) {
      file.lines.push({ text, kind: 'remove', before: before++ }); file.removed++; beforeLeft--;
    } else if (inHunk && text.startsWith(' ')) {
      file.lines.push({ text, kind: 'context', before: before++, after: after++ }); beforeLeft--; afterLeft--;
    } else {
      file.lines.push({ text, kind: 'meta' });
    }
  }
  return files;
}

function splitRows(lines: readonly Line[]): Row[] {
  const rows: Row[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index++];
    if (!line) break;
    if (line.kind === 'context') rows.push({ left: line, right: line });
    else if (line.kind !== 'add' && line.kind !== 'remove') rows.push({ full: line });
    else {
      const removed: Line[] = [], added: Line[] = [];
      let change: Line | undefined = line;
      while (change?.kind === 'remove' || change?.kind === 'add') {
        (change.kind === 'remove' ? removed : added).push(change);
        change = lines[index++];
      }
      index--;
      for (let row = 0; row < Math.max(removed.length, added.length); row++) {
        const left = removed[row], right = added[row];
        rows.push({ ...(left ? { left } : {}), ...(right ? { right } : {}) });
      }
    }
  }
  return rows;
}

function Tokens({ text }: Readonly<{ text: string }>) {
  const pattern = /(?<comment>\/\/.*|\/\*.*?\*\/)|(?<string>"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(?<keyword>\b(?:async|await|class|const|else|export|false|from|function|if|import|interface|let|new|null|return|throw|true|type|undefined|var)\b)|(?<number>\b\d+(?:\.\d+)?\b)/g;
  let offset = 0;
  return <>{Array.from(text.matchAll(pattern), (match) => {
    const index = match.index;
    const plain = text.slice(offset, index);
    offset = index + match[0].length;
    const token = Object.keys(match.groups ?? {}).find((key) => match.groups?.[key] !== undefined);
    return <span className="diff-token-group" key={index}>{plain}<span className={`diff-token-${token ?? 'plain'}`}>{match[0]}</span></span>;
  })}{text.slice(offset)}</>;
}

const tone = ({ kind }: Line) => `diff-${kind}`;

function Code({ line }: Readonly<{ line: Line }>) {
  return <code className={`diff-code ${tone(line)}`}>{line.kind === 'meta' || line.kind === 'hunk' ? line.text : <Tokens text={line.text} />}</code>;
}

function Cell({ line, side }: Readonly<{ line: Line | undefined; side: 'before' | 'after' }>) {
  return <div className="diff-cell">{line && <><span className="diff-number">{line[side]}</span><Code line={line} /></>}</div>;
}

function Lines({ lines, split }: Readonly<{ lines: readonly Line[]; split: boolean }>) {
  if (split) return <>{splitRows(lines).map(({ left, right, full }, index) => <div className="diff-line diff-line-split" key={index}>
    {full ? <div className="diff-full"><Code line={full} /></div> : <><Cell line={left} side="before" /><Cell line={right} side="after" /></>}
  </div>)}</>;
  return <>{lines.map((line, index) => <div className="diff-line diff-line-unified" key={index}>
    <span className="diff-number">{line.before}</span><span className="diff-number">{line.after}</span><Code line={line} />
  </div>)}</>;
}

function DiffBlock({ lines, split }: Readonly<{ lines: Line[]; split: boolean }>) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  if (lines[0]?.kind !== 'context' || lines.length <= 6) return <Lines lines={lines} split={split} />;
  const hiddenCount = lines.length - 4;
  return <><Lines lines={lines.slice(0, 2)} split={split} /><button type="button" className="button diff-fold" aria-expanded={expanded}
    aria-controls={id} onClick={() => { setExpanded(!expanded); }}>{expanded ? 'Hide' : 'Show'} {hiddenCount} unchanged lines</button>
    <div id={id} hidden={!expanded}>{expanded && <Lines lines={lines.slice(2, -2)} split={split} />}</div>
    <Lines lines={lines.slice(-2)} split={split} /></>;
}

function blocks(lines: readonly Line[]) {
  const result: Line[][] = [];
  let segment: Line[] = [];
  for (const line of lines) {
    const last = segment.at(-1);
    if (last && (last.kind === 'context') !== (line.kind === 'context')) { result.push(segment); segment = []; }
    segment.push(line);
  }
  if (segment.length) result.push(segment);
  return result;
}

export function DiffViewer({ diff }: Readonly<{ diff: string | null }>) {
  const id = useId();
  const [split, showSplit] = useState(false);
  const files = useMemo(() => diff?.trim() ? parseDiff(diff) : [], [diff]);
  if (!files.length) return <p>No diff recorded.</p>;
  return <div className="incident-diff">
    <div className="row diff-toolbar" role="group" aria-label="Diff view">
      <button className="button" type="button" aria-pressed={!split} onClick={() => { showSplit(false); }}>Unified</button>
      <button className="button" type="button" aria-pressed={split} onClick={() => { showSplit(true); }}>Split</button>
      <span>{files.length} {files.length === 1 ? 'file' : 'files'} · +{files.reduce((sum, file) => sum + file.added, 0)} / −{files.reduce((sum, file) => sum + file.removed, 0)}</span>
    </div>
    {files.length > 1 && <ul className="diff-file-list row" aria-label="Jump to changed file">{files.map((file, index) => <li key={index}>
      <a href={`#${id}-file-${String(index)}`}><code>{file.path}</code></a> <span className="muted">+{file.added} / −{file.removed}</span>
    </li>)}</ul>}
    {files.map((file, index) => <section className="diff-file" key={`${file.path}:${String(index)}`}>
      <h4 id={`${id}-file-${String(index)}`} tabIndex={-1}><code>{file.path}</code></h4>
      <div className="diff diff-scroll" role="region" aria-label={`${split ? 'Split' : 'Unified'} diff: ${file.path}`}>
        <div className={split ? 'diff-content diff-content-split' : 'diff-content'}>
          {split && <div className="diff-side-labels"><span>Before</span><span>After</span></div>}
          {blocks(file.lines).map((lines, block) => <DiffBlock lines={lines} split={split} key={block} />)}
        </div>
      </div>
    </section>)}
  </div>;
}
