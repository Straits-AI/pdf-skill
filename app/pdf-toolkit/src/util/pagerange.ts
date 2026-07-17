import { OpError } from './result.js';

/**
 * Parse a 1-based page range expression such as "1-5,8,11-20" into a sorted,
 * de-duplicated list of 1-based page numbers. The token "all" resolves against
 * the document page count.
 */
export function parsePageRange(expr: string | undefined, pageCount: number): number[] {
  if (expr === undefined || expr.trim() === '' || expr.trim().toLowerCase() === 'all') {
    return Array.from({ length: pageCount }, (_, i) => i + 1);
  }
  const pages = new Set<number>();
  for (const rawPart of expr.split(',')) {
    const part = rawPart.trim();
    if (part === '') continue;
    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10);
      const end = parseInt(rangeMatch[2], 10);
      if (start < 1 || end < start || end > pageCount) {
        throw new OpError(
          `Invalid page range "${part}": document has ${pageCount} page(s).`,
          'BAD_PAGE_RANGE',
        );
      }
      for (let p = start; p <= end; p++) pages.add(p);
      continue;
    }
    if (/^\d+$/.test(part)) {
      const page = parseInt(part, 10);
      if (page < 1 || page > pageCount) {
        throw new OpError(
          `Page ${page} is out of range: document has ${pageCount} page(s).`,
          'BAD_PAGE_RANGE',
        );
      }
      pages.add(page);
      continue;
    }
    throw new OpError(`Cannot parse page range token "${part}".`, 'BAD_PAGE_RANGE');
  }
  return [...pages].sort((a, b) => a - b);
}

/**
 * Parse an ordering expression such as "3,1,2,4-12" that must describe a full
 * permutation of the document's pages.
 */
export function parsePageOrder(expr: string, pageCount: number): number[] {
  const order: number[] = [];
  for (const rawPart of expr.split(',')) {
    const part = rawPart.trim();
    if (part === '') continue;
    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10);
      const end = parseInt(rangeMatch[2], 10);
      for (let p = start; p <= end; p++) order.push(p);
      continue;
    }
    if (/^\d+$/.test(part)) {
      order.push(parseInt(part, 10));
      continue;
    }
    throw new OpError(`Cannot parse order token "${part}".`, 'BAD_PAGE_ORDER');
  }
  const sorted = [...order].sort((a, b) => a - b);
  const expected = Array.from({ length: pageCount }, (_, i) => i + 1);
  if (sorted.length !== pageCount || sorted.some((p, i) => p !== expected[i])) {
    throw new OpError(
      `Order expression "${expr}" must list every page 1..${pageCount} exactly once.`,
      'BAD_PAGE_ORDER',
    );
  }
  return order;
}

/** Expand "1-5,8" style expressions that allow exclusions, e.g. for --exclude-pages. */
export function parseOptionalPages(expr: string | undefined, pageCount: number): Set<number> {
  return new Set(parsePageRange(expr, pageCount));
}
