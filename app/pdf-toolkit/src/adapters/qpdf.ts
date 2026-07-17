import { run } from './proc.js';
import { OpError } from '../util/result.js';

/**
 * qpdf adapter — structural validation, encryption/decryption, permission
 * management, compression-friendly rewrites, and JSON inspection.
 */

export interface QpdfCheckResult {
  ok: boolean;
  version?: string;
  warnings: string[];
  errors: string[];
  raw: string;
}

/** Structural check of a PDF. Equivalent to `qpdf --check`. */
export async function qpdfCheck(file: string, password?: string): Promise<QpdfCheckResult> {
  const args = ['--check'];
  if (password !== undefined) args.push(`--password=${password}`);
  args.push(file);
  const { stdout, stderr } = await run('qpdf', args, { allowExitCodes: [0, 2, 3], secrets: password !== undefined ? [password] : [] });
  const combined = `${stdout}\n${stderr}`;
  const syntaxOk = /no syntax or stream encoding errors found/i.test(combined);
  const warnings: string[] = [];
  const errors: string[] = [];
  for (const line of combined.split('\n')) {
    const l = line.trim();
    if (l === '' || /may still contain/i.test(l) || /^checking /i.test(l)) continue;
    if (/warning/i.test(l)) warnings.push(l);
    else if (!syntaxOk && /error|invalid|fatal|expected/i.test(l)) errors.push(l);
  }
  const versionMatch = combined.match(/PDF Version:\s*(\S+)/);
  return {
    ok: syntaxOk,
    version: versionMatch?.[1],
    warnings,
    errors,
    raw: combined.trim(),
  };
}

/** qpdf --json output (structure, pages, outlines). Throws if the file cannot be read. */
export async function qpdfJson(file: string, password?: string): Promise<Record<string, unknown>> {
  const args = ['--json', '--json-key=pages', '--json-key=outlines', '--json-key=attachments', '--json-key=encrypt'];
  if (password !== undefined) args.push(`--password=${password}`);
  args.push(file);
  const { stdout } = await run('qpdf', args, { secrets: password !== undefined ? [password] : [] });
  return JSON.parse(stdout) as Record<string, unknown>;
}

export interface EncryptOptions {
  userPassword?: string;
  ownerPassword?: string;
  print?: 'full' | 'low' | 'none';
  extract?: boolean;
  modify?: 'all' | 'none';
  annotate?: boolean;
  form?: boolean;
  accessibility?: boolean;
}

/** Encrypt a PDF with 256-bit AES. An empty user password means "no open password". */
export async function qpdfEncrypt(input: string, output: string, opts: EncryptOptions): Promise<void> {
  if (!opts.ownerPassword && !opts.userPassword) {
    throw new OpError('Encryption requires at least a user password or an owner password.', 'BAD_ARGS');
  }
  const user = opts.userPassword ?? '';
  const owner = opts.ownerPassword ?? randomOwnerSecret();
  // qpdf syntax: --encrypt user owner 256 [encryption options] -- in out
  const args = ['--encrypt', user, owner, '256'];
  if (opts.print) args.push(`--print=${opts.print === 'full' ? 'y' : opts.print}`);
  if (opts.extract === false) args.push('--extract=n');
  if (opts.modify) args.push(`--modify=${opts.modify}`);
  if (opts.annotate === false) args.push('--annotate=n');
  if (opts.form === false) args.push('--form=n');
  if (opts.accessibility === false) args.push('--accessibility=n');
  args.push('--', input, output);
  await run('qpdf', args, { secrets: [user, owner].filter(Boolean) });
}

/** Remove encryption. Requires a valid password; never attempts to crack. */
export async function qpdfDecrypt(input: string, output: string, password: string): Promise<void> {
  const args = ['--decrypt', `--password=${password}`, input, output];
  try {
    await run('qpdf', args, { secrets: [password] });
  } catch (err) {
    if (err instanceof OpError && /invalid password/i.test(String(err.details ? (err.details as { stderr?: string }).stderr ?? err.message : err.message))) {
      throw new OpError('Decryption failed: the supplied password is invalid.', 'INVALID_PASSWORD');
    }
    throw err;
  }
}

/** Parse `qpdf --show-encryption` into a structured permission report. */
export async function qpdfPermissions(file: string, password?: string): Promise<Record<string, unknown>> {
  const args = ['--show-encryption'];
  if (password !== undefined) args.push(`--password=${password}`);
  args.push(file);
  const { stdout, code } = await run('qpdf', args, { allowExitCodes: [0, 2], secrets: password !== undefined ? [password] : [] });
  if (code === 2 && /invalid password/i.test(stdout)) {
    throw new OpError('Cannot inspect permissions: the supplied password is invalid.', 'INVALID_PASSWORD');
  }
  const text = stdout;
  if (/File is not encrypted/i.test(text)) {
    return { encrypted: false };
  }
  const grab = (re: RegExp): string | undefined => text.match(re)?.[1]?.trim();
  const printLow = grab(/^print low resolution:[ \t]*(.+)$/im);
  const printHigh = grab(/^print high resolution:[ \t]*(.+)$/im);
  const isAllowed = (v: string | undefined): boolean => /^allowed$/i.test(v?.trim() ?? '');
  const print =
    printHigh === undefined && printLow === undefined
      ? undefined
      : isAllowed(printHigh)
        ? 'full'
        : isAllowed(printLow)
          ? 'low-resolution'
          : 'none';
  return {
    encrypted: true,
    suppliedPasswordIs: /Supplied password is (user|owner) password/i.exec(text)?.[1]?.toLowerCase(),
    userPasswordMatches: !/Supplied password is not valid/i.test(text),
    encryptionMethod: grab(/^file encryption method:[ \t]*(.+)$/im),
    permissions: {
      print,
      extract: grab(/^extract for any purpose:[ \t]*(.+)$/im),
      modify: grab(/^modify anything:[ \t]*(.+)$/im),
      annotate: grab(/^modify annotations:[ \t]*(.+)$/im),
      form: grab(/^modify forms:[ \t]*(.+)$/im),
      assemble: grab(/^modify document assembly:[ \t]*(.+)$/im),
      accessibility: grab(/^extract for accessibility:[ \t]*(.+)$/im),
    },
    raw: text.trim(),
  };
}

export interface CompressRewriteOptions {
  linearize?: boolean;
  objectStreams?: boolean;
  recompressFlate?: boolean;
}

/** Lossless structural rewrite used by the compression profiles. */
export async function qpdfRewrite(input: string, output: string, opts: CompressRewriteOptions): Promise<void> {
  const args: string[] = [];
  if (opts.linearize) args.push('--linearize');
  if (opts.objectStreams !== false) args.push('--object-streams=generate');
  if (opts.recompressFlate !== false) args.push('--recompress-flate');
  args.push('--stream-data=compress', '--decode-level=generalized', input, output);
  await run('qpdf', args);
}

function randomOwnerSecret(): string {
  return `owner-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 18)}`;
}
