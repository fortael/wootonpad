// edit-diff.js — what an Edit or a Write changed, as hunks to draw.
//
// The answer knows best: its `structuredPatch` has the real line numbers, the
// lines around the change, and every place a `replace_all` touched. Before it
// lands, for a call that failed, and for one whose record carries no patch, the
// hunk is worked out from the call's own two texts, without numbers.
//
// Plain data, no DOM; drawn by message-render.js.

/** Past this many cells the comparison is not worth its time: all out, all in. */
const MAX_CELLS = 1_000_000;

/** Text as lines. A last newline ends a line, it does not start another. */
function linesOf(text) {
  if (!text) return [];
  const lines = String(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** Two texts as one run of ` same`, `-out` and `+in` lines. */
export function compareLines(before, after) {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);

  const middle = [];
  if (x.length * y.length > MAX_CELLS) {
    middle.push(...x.map(l => `-${l}`), ...y.map(l => `+${l}`));
  } else {
    // The longest run of lines both keep, counted from the end.
    const width = y.length + 1;
    const kept = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        kept[i * width + j] = x[i] === y[j]
          ? kept[(i + 1) * width + j + 1] + 1
          : Math.max(kept[(i + 1) * width + j], kept[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { middle.push(` ${x[i]}`); i++; j++; }
      else if (i < x.length && (j === y.length || kept[(i + 1) * width + j] >= kept[i * width + j + 1])) middle.push(`-${x[i++]}`);
      else middle.push(`+${y[j++]}`);
    }
  }
  return [
    ...a.slice(0, start).map(l => ` ${l}`), ...middle,
    ...a.slice(a.length - end).map(l => ` ${l}`),
  ];
}

/**
 * The patch in a tool's parsed answer (`toolUseResult`), and only that: the
 * answer also holds the whole file as it was. Null when it has none — or when
 * the change is held for review and the file is still as it was.
 *
 * @returns {{ oldStart?: number, newStart?: number, lines: string[] }[]|null}
 */
export function patchOf(result) {
  if (!result || typeof result !== 'object' || result.staged || !Array.isArray(result.structuredPatch)) return null;
  if (result.type === 'create' && !result.structuredPatch.length) {
    return [{ oldStart: 0, newStart: 1, lines: linesOf(result.content).map(l => `+${l}`) }];
  }
  return result.structuredPatch.filter(hunk => Array.isArray(hunk?.lines));
}

/** What the call itself says it changes. A Write says only what the file becomes. */
export function hunksOfCall(name, input) {
  const before = name === 'Edit' ? input?.old_string : '';
  const after = name === 'Edit' ? input?.new_string : input?.content;
  if (typeof before !== 'string' || typeof after !== 'string') return [];
  const lines = compareLines(before, after);
  return lines.length ? [{ lines }] : [];
}

export function countLines(hunks) {
  let added = 0;
  let deleted = 0;
  for (const { lines } of hunks) {
    for (const line of lines) {
      if (line[0] === '+') added++;
      else if (line[0] === '-') deleted++;
    }
  }
  return { added, deleted };
}

/** Hunks as rows, each with its number in the file before and after. */
export function rowsOf(hunks) {
  return hunks.map(({ oldStart, newStart, lines }) => {
    let before = oldStart;
    let after = newStart;
    // "\ No newline at end of file" is about the line above, not one of its own.
    return lines.filter(line => line[0] !== '\\').map((line) => {
      const kind = line[0] === '+' ? 'added' : line[0] === '-' ? 'deleted' : 'same';
      const row = { kind, text: line.slice(1), before: null, after: null };
      if (kind !== 'added' && before != null) row.before = before++;
      if (kind !== 'deleted' && after != null) row.after = after++;
      return row;
    });
  });
}
