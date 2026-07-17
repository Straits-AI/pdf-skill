/**
 * Minimal ambient declarations for dependencies that ship without usable
 * TypeScript types under "moduleResolution": "bundler".
 */

declare module 'fontkit';

declare module 'bwip-js' {
  interface BwipOptions {
    bcid: string;
    text: string;
    scale?: number;
    height?: number;
    width?: number;
    includetext?: boolean;
    [key: string]: unknown;
  }
  function toBuffer(opts: BwipOptions): Promise<Buffer>;
  const bwipjs: { toBuffer: typeof toBuffer };
  export default bwipjs;
}
