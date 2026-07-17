import { run } from './proc.js';

/**
 * Poppler adapter — page info (pdfinfo), text extraction (pdftotext),
 * rendering (pdftoppm), fonts (pdffonts), images (pdfimages), attachments
 * (pdfdetach).
 */

export interface PdfInfo {
  pages?: number;
  pageSizePt?: { width: number; height: number };
  pdfVersion?: string;
  encrypted?: boolean;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  creationDate?: string;
  modDate?: string;
  tagged?: boolean;
  raw: string;
}

export async function pdfInfo(file: string, password?: string): Promise<PdfInfo> {
  const args = password !== undefined ? [`-upw`, password, file] : [file];
  const { stdout } = await run('pdfinfo', args, { secrets: password !== undefined ? [password] : [] });
  const info: PdfInfo = { raw: stdout.trim() };
  const field = (name: string): string | undefined => {
    // NOTE: [ \t]* not \s* — empty fields end at the newline, and \s would
    // swallow the next line's label.
    const m = stdout.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'im'));
    const v = m?.[1]?.trim();
    return v === '' ? undefined : v;
  };
  info.pages = field('Pages') ? parseInt(field('Pages')!, 10) : undefined;
  info.pdfVersion = field('PDF version');
  const size = field('Page size');
  if (size) {
    const m = size.match(/([\d.]+)\s*x\s*([\d.]+)\s*pts/);
    if (m) info.pageSizePt = { width: parseFloat(m[1]), height: parseFloat(m[2]) };
  }
  const enc = field('Encrypted');
  info.encrypted = enc ? !/^no/i.test(enc) : false;
  info.title = field('Title');
  info.author = field('Author');
  info.subject = field('Subject');
  info.keywords = field('Keywords');
  info.creator = field('Creator');
  info.producer = field('Producer');
  info.creationDate = field('CreationDate');
  info.modDate = field('ModDate');
  info.tagged = field('Tagged') ? /^yes/i.test(field('Tagged')!) : undefined;
  return info;
}

/** Extract text. When page is given, only that 1-based page is extracted. */
export async function pdfToText(
  file: string,
  opts: { page?: number; lastPage?: number; layout?: boolean; password?: string } = {},
): Promise<string> {
  const args: string[] = [];
  if (opts.layout !== false) args.push('-layout');
  if (opts.page !== undefined) args.push('-f', String(opts.page));
  if (opts.lastPage !== undefined) args.push('-l', String(opts.lastPage));
  else if (opts.page !== undefined) args.push('-l', String(opts.page));
  if (opts.password !== undefined) args.push('-upw', opts.password);
  args.push(file, '-');
  const { stdout } = await run('pdftotext', args, { secrets: opts.password !== undefined ? [opts.password] : [] });
  return stdout;
}

export interface RenderOptions {
  pages?: number[];
  format?: 'png' | 'jpeg';
  resolution?: number;
  password?: string;
}

/** Render pages to images. Returns the list of produced file paths. */
export async function pdfToImages(file: string, outPrefix: string, opts: RenderOptions = {}): Promise<string[]> {
  const format = opts.format ?? 'png';
  const args: string[] = [format === 'png' ? '-png' : '-jpeg'];
  args.push('-r', String(opts.resolution ?? 150));
  if (opts.pages && opts.pages.length > 0) {
    args.push('-f', String(Math.min(...opts.pages)));
    args.push('-l', String(Math.max(...opts.pages)));
  }
  if (opts.password !== undefined) args.push('-upw', opts.password);
  args.push(file, outPrefix);
  await run('pdftoppm', args, { secrets: opts.password !== undefined ? [opts.password] : [] });
  // pdftoppm names files outPrefix-1.png (zero-padded based on page count)
  const { readdir } = await import('node:fs/promises');
  const { dirname, basename } = await import('node:path');
  const dir = dirname(outPrefix);
  const base = basename(outPrefix);
  const files = (await readdir(dir))
    .filter((f) => f.startsWith(`${base}-`) && f.endsWith(`.${format === 'png' ? 'png' : 'jpg'}`))
    .sort();
  return files.map((f) => `${dir}/${f}`);
}

export interface FontInfo {
  name: string;
  type: string;
  embedded: boolean;
  subset: boolean;
  unicode: boolean;
}

export async function pdfFonts(file: string, password?: string): Promise<FontInfo[]> {
  const args = password !== undefined ? ['-upw', password, file] : [file];
  const { stdout } = await run('pdffonts', args, { secrets: password !== undefined ? [password] : [] });
  const lines = stdout.split('\n').slice(2); // skip header rows
  const fonts: FontInfo[] = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    const cols = line.trim().split(/\s{2,}|\s+/);
    // Columns: name type encoding emb sub uni object ID
    if (cols.length < 6) continue;
    const embIdx = cols.findIndex((c) => /^(yes|no)$/.test(c));
    if (embIdx === -1) continue;
    fonts.push({
      name: cols.slice(0, embIdx - 2).join(' ') || cols[0],
      type: cols[embIdx - 2] ?? '',
      embedded: cols[embIdx] === 'yes',
      subset: cols[embIdx + 1] === 'yes',
      unicode: cols[embIdx + 2] === 'yes',
    });
  }
  return fonts;
}

export interface ImageInfo {
  page: number;
  width: number;
  height: number;
}

/** List raster images per page (used for scan detection and size analysis). */
export async function pdfImages(file: string, password?: string): Promise<ImageInfo[]> {
  const args = ['-list'];
  if (password !== undefined) args.push('-upw', password);
  args.push(file);
  const { stdout } = await run('pdfimages', args, { secrets: password !== undefined ? [password] : [] });
  const images: ImageInfo[] = [];
  for (const line of stdout.split('\n').slice(2)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 6 || !/^\d+$/.test(cols[0])) continue;
    images.push({
      page: parseInt(cols[0], 10),
      width: parseInt(cols[3], 10),
      height: parseInt(cols[4], 10),
    });
  }
  return images;
}

/** List embedded attachments. */
export async function pdfAttachments(file: string, password?: string): Promise<string[]> {
  const args = ['-list'];
  if (password !== undefined) args.push('-upw', password);
  args.push(file);
  const { stdout, code } = await run('pdfdetach', args, { allowExitCodes: [0, 1], secrets: password !== undefined ? [password] : [] });
  if (code !== 0) return [];
  const names: string[] = [];
  for (const line of stdout.split('\n')) {
    const m = line.match(/^\s*\d+:\s*(.+)$/);
    if (m) names.push(m[1].trim());
  }
  return names;
}

/** Extract all embedded images into an output directory. Returns produced paths. */
export async function pdfExtractImages(file: string, outPrefix: string, password?: string): Promise<string[]> {
  const args = ['-all'];
  if (password !== undefined) args.push('-upw', password);
  args.push(file, outPrefix);
  await run('pdfimages', args, { secrets: password !== undefined ? [password] : [] });
  const { readdir } = await import('node:fs/promises');
  const { dirname, basename } = await import('node:path');
  const dir = dirname(outPrefix);
  const base = basename(outPrefix);
  const files = (await readdir(dir)).filter((f) => f.startsWith(base)).sort();
  return files.map((f) => `${dir}/${f}`);
}
