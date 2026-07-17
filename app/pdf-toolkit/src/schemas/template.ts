/**
 * Declarative template schema (memo §7.2).
 *
 * Coordinates are millimetres measured from the TOP-LEFT of the page — the
 * same convention used by visual template designers. CLI overlay commands
 * instead use PDF points with the native bottom-left origin.
 */

export type TemplateFieldType =
  | 'text'
  | 'multiline-text'
  | 'image'
  | 'qr'
  | 'barcode'
  | 'checkmark'
  | 'line'
  | 'rectangle'
  | 'date';

export interface TemplateField {
  name: string;
  type: TemplateFieldType;
  page: number; // 1-based
  x: number; // mm from left
  y: number; // mm from top
  width?: number; // mm
  height?: number; // mm
  // text-ish options
  fontSize?: number; // pt
  font?: string; // built-in font name
  fontFile?: string; // TTF/OTF path for non-Latin text
  color?: string; // #rrggbb | rgb(r,g,b) | named
  align?: 'left' | 'center' | 'right';
  maxLines?: number;
  lineHeight?: number; // multiplier, default 1.2
  overflow?: 'shrink' | 'wrap' | 'clip' | 'error';
  dateFormat?: string; // tokens: YYYY MM DD HH mm
  // image-ish options
  size?: number; // qr/checkmark square size, mm
  barcodeType?: string; // e.g. code128, qrcode handled by type 'qr'
  opacity?: number; // 0..1
  // static value or {{placeholder}} binding
  value?: string;
}

export interface TemplateDefinition {
  templateId: string;
  basePdf?: string;
  description?: string;
  fields: TemplateField[];
}
