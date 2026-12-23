import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { logger } from '../utils/logger.js';

/**
 * Logos for the reports Bid Bison builds (PPC audit PDF and slides) when the account has no agency
 * branding: the Bid Bison logo with "Powered by" the eStore Factory logo under it, as the app's
 * sidebar shows. Files live in backend/assets (copied into the Docker image), read from
 * src/lib (tsx) and dist/lib (build) alike. A missing file is '' and the report goes out without it.
 */
function loadPng(file: string): string {
  const path = fileURLToPath(new URL(`../../assets/${file}`, import.meta.url));
  try {
    return 'data:image/png;base64,' + readFileSync(path).toString('base64');
  } catch (err) {
    logger.warn(`report-logos: ${file} not found at ${path}`, { error: (err as Error).message });
    return '';
  }
}

/** Bid Bison logo, 958 x 663. */
export const BIDBISON_REPORT_LOGO = loadPng('bidbison-logo.png');
/** eStore Factory logo, 1200 x 175 (the one emails use). */
export const ESF_REPORT_LOGO = loadPng('esf-logo.png');
export const POWERED_BY = 'POWERED BY';
