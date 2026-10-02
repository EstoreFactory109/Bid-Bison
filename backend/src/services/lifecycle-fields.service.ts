/**
 * Merge-field values for lifecycle emails (spec section 9).
 *
 * Returns every field the email might use. The template decides which ones it
 * actually needs, and a needed field left null or empty makes the sweep hold
 * the email — so a value that cannot be known is returned as null, never
 * guessed at.
 */

import type { User } from '../models/user.model.js';
import type { LifecycleEmailDef } from '../config/lifecycle-flows.js';
import type { MergeFields } from './email-template.service.js';
import { trackUrl, unsubscribeUrl } from './mail.service.js';

/** Signup first name, then the first word of the full name, then the spec's "there". */
export function firstNameOf(user: Pick<User, 'first_name' | 'name'>): string {
  const first = user.first_name?.trim();
  if (first) return first;
  const fromName = user.name?.trim().split(/\s+/)[0];
  return fromName || 'there';
}

function env(name: string): string | null {
  const v = process.env[name]?.trim();
  return v ? v : null;
}

export async function lifecycleFields(user: User, email: LifecycleEmailDef): Promise<MergeFields> {
  return {
    first_name:      firstNameOf(user),
    unsubscribe_url: unsubscribeUrl(user.id),
    // Legal postal address, required in every marketing email footer.
    company_address: env('COMPANY_ADDRESS'),
    // Through the click-tracking redirect, which records the click and lands on
    // the onboarding wizard with this email's UTM tags.
    connect_url:     trackUrl(user.id, 'connect', email.key),
    video_url:       env('LIFECYCLE_VIDEO_URL'),
  };
}
