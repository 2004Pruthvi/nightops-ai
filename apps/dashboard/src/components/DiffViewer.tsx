import { unknown } from './ui.js';

const classify = (line: string) => line.startsWith('@@') ? 'diff-hunk' : line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : '';
export function DiffViewer({ diff }: Readonly<{ diff: string | null }>) {
  if (!diff) return <p>{unknown}</p>;
  let offset = 0;
  return <pre className="diff" tabIndex={0} aria-label="Unified diff"><code>{diff.split('\n').map((line) => {
    const start = offset;
    offset += line.length + 1;
    return <span className={classify(line)} key={start}>{line}{'\n'}</span>;
  })}</code></pre>;
}
