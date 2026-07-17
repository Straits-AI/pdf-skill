import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { OpError } from '../util/result.js';

const execFileAsync = promisify(execFile);

export interface ProcResult {
  stdout: string;
  stderr: string;
  code: number;
}

const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Run an external binary without a shell. Throws OpError on non-zero exit.
 *
 * Callers passing password values on the child's command line (qpdf
 * `--password=`/positional, poppler `-upw`) must list them in `opts.secrets`
 * so they are scrubbed from every error surface: args, stderr, and message.
 */
export async function run(
  bin: string,
  args: string[],
  opts: { allowExitCodes?: number[]; input?: Buffer; secrets?: string[] } = {},
): Promise<ProcResult> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8',
    });
    return { stdout: stdout ?? '', stderr: stderr ?? '', code: 0 };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    if (e.code === 'ENOENT') {
      throw new OpError(
        `Required binary "${bin}" was not found on PATH. Install it or run \`pdf doctor\` to diagnose the environment.`,
        'MISSING_BINARY',
        { bin },
      );
    }
    const code = typeof e.code === 'number' ? e.code : -1;
    if (opts.allowExitCodes?.includes(code)) {
      return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', code };
    }
    const detail = redactText((e.stderr || e.stdout || e.message || '').toString().trim(), opts.secrets);
    throw new OpError(
      `"${bin}" exited with code ${code}${detail ? `: ${firstLines(detail)}` : ''}`,
      'PROC_FAILED',
      { bin, args: redactSecrets(args, opts.secrets), code, stderr: redactText(e.stderr ?? '', opts.secrets) },
    );
  }
}

/** Check whether a binary is available on PATH. */
export async function hasBinary(bin: string): Promise<boolean> {
  try {
    await execFileAsync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' });
    return true;
  } catch {
    return false;
  }
}

function firstLines(text: string, n = 4): string {
  return text.split('\n').slice(0, n).join('\n');
}

/** Never leak password values into error details. */
function redactSecrets(args: string[], secrets: string[] = []): string[] {
  return args.map((a) => {
    if (a.startsWith('--password=')) return '--password=***';
    return redactText(a, secrets);
  });
}

function redactText(text: string, secrets: string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('***');
  }
  return out;
}
