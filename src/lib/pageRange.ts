/**
 * Page ranges as people type them for printing: "1-3, 6, 9-". Numbers are 1-based positions in
 * the page list; an open end runs to the last page.
 */

export type PageRangeErrorCode = 'empty' | 'invalid' | 'outOfRange';

export class PageRangeError extends Error {
  constructor(
    readonly code: PageRangeErrorCode,
    readonly part?: string,
    readonly pageCount?: number,
  ) {
    super(
      code === 'empty'
        ? 'Type page numbers, such as 1-3, 6'
        : code === 'invalid'
          ? `"${part}" is not a page or a range`
          : `"${part}" is outside pages 1-${pageCount}`,
    );
  }
}

const PART_PATTERN = /^(\d+)?\s*(?:(-|–)\s*(\d+)?)?$/;

/** Zero-based positions selected by `text`, in ascending order, for a list of `pageCount`. */
export function parsePageRange(text: string, pageCount: number): number[] {
  const parts = text
    .split(/[,，、]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) throw new PageRangeError('empty');

  const selected = new Set<number>();
  for (const part of parts) {
    // Keep the original spelling in errors so the user can find it in the input.
    const normalised = part
      .replace(/[０-９]/g, (digit) => digit.normalize('NFKC'))
      .replace(/[～~－—]/g, '-');
    const match = PART_PATTERN.exec(normalised);
    const isRange = match?.[2] !== undefined;
    if (!match || (!match[1] && !isRange) || (!match[1] && !match[3])) {
      throw new PageRangeError('invalid', part);
    }
    const first = match[1] ? Number(match[1]) : 1;
    const last = isRange ? (match[3] ? Number(match[3]) : pageCount) : first;
    if (first < 1 || last > pageCount || first > last) {
      throw new PageRangeError('outOfRange', part, pageCount);
    }
    for (let page = first; page <= last; page++) selected.add(page - 1);
  }
  return [...selected].sort((first, second) => first - second);
}

/** The shortest range text for zero-based `positions`, e.g. [0, 1, 2, 5] -> "1-3, 6". */
export function formatPageRange(positions: number[]): string {
  const sorted = [...new Set(positions)].sort((first, second) => first - second);
  const parts: string[] = [];
  let start = 0;
  while (start < sorted.length) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++;
    const first = sorted[start] + 1;
    const last = sorted[end] + 1;
    parts.push(first === last ? String(first) : `${first}-${last}`);
    start = end + 1;
  }
  return parts.join(', ');
}
