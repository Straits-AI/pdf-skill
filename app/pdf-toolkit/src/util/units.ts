import { rgb, type RGB } from 'pdf-lib';
import { OpError } from './result.js';

/** Points per millimetre. Template JSON uses mm (top-left origin); PDF uses pt. */
export const PT_PER_MM = 72 / 25.4;

export function mmToPt(mm: number): number {
  return mm * PT_PER_MM;
}

/** Parse "#rrggbb", "rgb(r,g,b)", or a few named colours into a pdf-lib RGB. */
export function parseColor(input: string | undefined, fallback: RGB = rgb(0, 0, 0)): RGB {
  if (!input) return fallback;
  const value = input.trim().toLowerCase();
  const named: Record<string, [number, number, number]> = {
    black: [0, 0, 0],
    white: [1, 1, 1],
    red: [1, 0, 0],
    green: [0, 0.5, 0],
    blue: [0, 0, 1],
    gray: [0.5, 0.5, 0.5],
    grey: [0.5, 0.5, 0.5],
    lightgray: [0.83, 0.83, 0.83],
    lightgrey: [0.83, 0.83, 0.83],
    darkred: [0.55, 0, 0],
    navy: [0, 0, 0.5],
  };
  if (value in named) {
    const [r, g, b] = named[value];
    return rgb(r, g, b);
  }
  const hex = value.match(/^#?([0-9a-f]{6})$/);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }
  const rgbMatch = value.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  if (rgbMatch) {
    return rgb(
      parseInt(rgbMatch[1], 10) / 255,
      parseInt(rgbMatch[2], 10) / 255,
      parseInt(rgbMatch[3], 10) / 255,
    );
  }
  throw new OpError(`Cannot parse colour "${input}". Use #rrggbb, rgb(r,g,b), or a named colour.`, 'BAD_COLOR');
}

/** Parse a byte-size string such as "8MB", "500KB", "1.5MiB" into bytes. */
export function parseSize(input: string): number {
  const m = input.trim().match(/^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|kib|mib|gib)?$/i);
  if (!m) throw new OpError(`Cannot parse size "${input}". Examples: 8MB, 500KB.`, 'BAD_SIZE');
  const n = parseFloat(m[1]);
  const unit = (m[2] ?? 'b').toLowerCase();
  const factors: Record<string, number> = {
    b: 1,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
  };
  return Math.round(n * factors[unit]);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1000 ** 2) return `${(bytes / 1000 ** 2).toFixed(2)} MB`;
  if (bytes >= 1000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${bytes} B`;
}
