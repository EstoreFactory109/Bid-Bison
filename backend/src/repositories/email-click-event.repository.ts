import { db } from '../config/db.js';
import { emailClickEvents } from '../db/schema.js';
import { parseUserId } from '../lib/user-id.js';
import type { ClickLinkType } from '../utils/click-track-token.util.js';

export const emailClickEventRepository = {
  /** Audit-log insert. Best-effort — never blocks the click-redirect on failure. */
  async insert(userId: string | number, linkType: ClickLinkType, sourceEmail: string): Promise<void> {
    const n = parseUserId(userId);
    if (n === null) return;
    const now = Math.floor(Date.now() / 1000);
    await db.insert(emailClickEvents).values({
      user_id: n,
      link_type: linkType,
      source_email: sourceEmail,
      clicked_at: now,
      created_at: now,
    }).catch(() => null);
  },
};
