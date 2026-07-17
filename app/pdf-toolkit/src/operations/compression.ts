import { stat, copyFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { qpdfRewrite } from '../adapters/qpdf.js';
import { warnIfSigned } from '../adapters/pdfLib.js';
import { hasBinary, run } from '../adapters/proc.js';
import { ResultBuilder, type OperationResult } from '../util/result.js';
import { parseSize, formatBytes } from '../util/units.js';

/**
 * Compression engine — profile-driven size optimization.
 *
 * Primary backend: Ghostscript (image downsampling, recompression) when the
 * binary is available. Fallback: qpdf lossless structural rewrite (object
 * streams, flate recompression, optional linearization). A requested target
 * size is treated as a target, not a guarantee.
 */

export type CompressionProfile = 'lossless' | 'email' | 'web' | 'print' | 'aggressive' | 'grayscale' | 'archive';

export interface CompressOptions {
  profile?: CompressionProfile;
  targetSize?: string; // e.g. "8MB"
  output: string;
}

const GS_SETTINGS: Record<string, string> = {
  email: '/ebook', // 150 dpi
  web: '/ebook',
  print: '/printer', // 300 dpi
  aggressive: '/screen', // 72 dpi
  grayscale: '/ebook',
};

export async function compressPdf(input: string, opts: CompressOptions): Promise<OperationResult> {
  const profile: CompressionProfile = opts.profile ?? 'email';
  const rb = new ResultBuilder('compress', [input]).engine('qpdf');
  await warnIfSigned(input, rb);
  const originalSize = (await stat(input)).size;
  const targetBytes = opts.targetSize ? parseSize(opts.targetSize) : undefined;
  const gs = await hasBinary('gs');

  if (gs && profile !== 'lossless' && profile !== 'archive') {
    rb.engine('ghostscript');
    const setting = GS_SETTINGS[profile] ?? '/ebook';
    const args = [
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.5',
      `-dPDFSETTINGS=${setting}`,
      '-dNOPAUSE',
      '-dQUIET',
      '-dBATCH',
      `-sOutputFile=${opts.output}`,
    ];
    if (profile === 'grayscale') args.push('-sColorConversionStrategy=Gray', '-dProcessColorModel=/DeviceGray');
    args.push(input);
    await run('gs', args);
  } else {
    if (!gs && profile !== 'lossless' && profile !== 'archive') {
      rb.warn(
        `Ghostscript not found; profile "${profile}" fell back to lossless structural compression only. Images were not downsampled.`,
      );
    }
    await qpdfRewrite(input, opts.output, {
      linearize: profile === 'web',
      objectStreams: true,
      recompressFlate: true,
    });
  }

  let outputSize = (await stat(opts.output)).size;

  // Never make the file bigger in the name of compression.
  if (outputSize >= originalSize) {
    await copyFile(input, opts.output);
    outputSize = originalSize;
    rb.warn('Compressed output was not smaller than the input; the original file was copied instead.');
  }

  if (targetBytes && outputSize > targetBytes) {
    rb.warn(
      `Target size ${formatBytes(targetBytes)} not met (got ${formatBytes(outputSize)}). Target size is a goal, not a guarantee${gs ? '' : '; installing Ghostscript enables image downsampling for smaller outputs'}.`,
    );
  }

  const reduction = originalSize > 0 ? ((originalSize - outputSize) / originalSize) * 100 : 0;
  rb.step({ type: 'compress', profile, originalSize, outputSize });
  return rb.done(
    opts.output,
    `Compressed ${basename(input)} from ${formatBytes(originalSize)} to ${formatBytes(outputSize)} (${reduction.toFixed(1)}% smaller, profile "${profile}").`,
    {
      originalSize,
      outputSize,
      reductionPercentage: Math.round(reduction * 10) / 10,
      profile,
      targetMet: targetBytes ? outputSize <= targetBytes : undefined,
    },
  );
}
