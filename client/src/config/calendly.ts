/**
 * Single source of truth for the Calendly scheduling link.
 *
 * Two consumers with different needs:
 *  - the Book a Call page embeds it in an iframe (`embed_type=Inline`)
 *  - the onboarding wizard opens it in a new tab (no embed params)
 * Both prefill the signed-in user's name/email so the visitor doesn't retype them.
 */
export const CALENDLY_BASE = 'https://calendly.com/bidbison-support/30min';

function getUser(): { name?: string; email?: string } {
  try {
    return JSON.parse(localStorage.getItem('user_data') || '{}');
  } catch {
    return {};
  }
}

export function buildCalendlyUrl(extraParams: Record<string, string> = {}): string {
  const user = getUser();
  const params = new URLSearchParams({
    hide_landing_page_details: '1',
    hide_gdpr_banner: '1',
    primary_color: 'E5484D',
    ...extraParams,
  });
  if (user.name) params.set('name', user.name);
  if (user.email) params.set('email', user.email);
  return `${CALENDLY_BASE}?${params.toString()}`;
}

/** Opens the scheduling page in a new tab. */
export function openCalendly(): void {
  window.open(buildCalendlyUrl(), '_blank', 'noopener,noreferrer');
}
