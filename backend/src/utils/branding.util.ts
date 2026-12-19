/**
 * White-label reports (Aakaar list #94): an agency's name, colours and logo on the reports its
 * clients receive (the PPC audit PDF and slide deck, the scheduled report email). Pure: cleans
 * what an agency types and decides which colours are readable. Stored per agency in main-DB
 * `agency_branding`; a client of the agency gets the agency's look (services/agency-branding.service.ts).
 */

export interface Branding {
  /** Shown instead of "Bid Bison" on the report. */
  name: string;
  /** Headings, the title slide background, the email header ('#RRGGBB'). */
  primary: string;
  /** Rules and small highlights ('#RRGGBB'). */
  accent: string;
  /** 'data:image/png;base64,...' or jpeg; null = the name in text. */
  logo: string | null;
  /** Changes with every save: part of the report caches' keys. */
  version: number;
}

/** What the reports use when the account has no agency branding. */
export const DEFAULT_BRANDING: Omit<Branding, 'version'> = { name: 'Bid Bison', primary: '#0F1923', accent: '#F59E0B', logo: null };

export const MAX_LOGO_BYTES = 250 * 1024;
export const MAX_NAME_CHARS = 60;

const HEX = /^#[0-9a-fA-F]{6}$/;

/** WCAG relative luminance of '#RRGGBB'. */
export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

/** WCAG contrast ratio between two '#RRGGBB' colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Smallest contrast white text needs on the primary colour (title slide, email header). */
export const MIN_PRIMARY_CONTRAST = 3;
/** Smallest contrast the accent needs against white (rules and bars on a white page). */
export const MIN_ACCENT_CONTRAST = 1.8;

/** A PNG or JPEG data URL of at most MAX_LOGO_BYTES whose bytes really are that image. */
export function logoProblem(logo: string): string | null {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(logo);
  if (!m) return 'The logo must be a PNG or JPEG image.';
  const bytes = Buffer.from(m[2]!, 'base64');
  if (bytes.length > MAX_LOGO_BYTES) return `The logo must be under ${Math.round(MAX_LOGO_BYTES / 1024)} KB.`;
  const png = bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if ((m[1] === 'png' && !png) || (m[1] === 'jpeg' && !jpg)) return 'That file is not a valid PNG or JPEG image.';
  return null;
}

export type BrandingInput = Omit<Branding, 'version'>;

/** Cleans what an agency sent. `logo: ''` or null removes the logo; a missing logo keeps `current`'s. */
export function normalizeBranding(body: unknown, current?: BrandingInput | null): { value: BrandingInput } | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const name = String(b['name'] ?? current?.name ?? '').replace(/[\u2014\u2013]/g, '-').replace(/\s+/g, ' ').trim();
  if (!name) return { error: 'Add the name that should appear on the reports.' };
  if (name.length > MAX_NAME_CHARS) return { error: `The name can be at most ${MAX_NAME_CHARS} characters.` };

  const primary = String(b['primary'] ?? current?.primary ?? DEFAULT_BRANDING.primary).trim();
  const accent = String(b['accent'] ?? current?.accent ?? DEFAULT_BRANDING.accent).trim();
  if (!HEX.test(primary) || !HEX.test(accent)) return { error: 'Colours must look like #1A2B3C.' };
  if (contrast(primary, '#FFFFFF') < MIN_PRIMARY_CONTRAST) return { error: 'The main colour is too light for white text. Choose a darker one.' };
  if (contrast(accent, '#FFFFFF') < MIN_ACCENT_CONTRAST) return { error: 'The accent colour is too light to see on white. Choose a darker one.' };

  let logo: string | null = current?.logo ?? null;
  if ('logo' in b) {
    const raw = b['logo'];
    if (raw == null || raw === '') logo = null;
    else {
      const problem = logoProblem(String(raw));
      if (problem) return { error: problem };
      logo = String(raw);
    }
  }
  return { value: { name, primary: primary.toUpperCase(), accent: accent.toUpperCase(), logo } };
}

/** pdfmake / pptxgenjs want the colour without '#' in the latter. */
export const bare = (hex: string): string => hex.replace('#', '');
