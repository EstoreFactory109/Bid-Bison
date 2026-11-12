import type { Request, Response } from 'express';
import { verifyClickToken, type ClickLinkType } from '../utils/click-track-token.util.js';
import { userRepository } from '../repositories/user.repository.js';
import { emailClickEventRepository } from '../repositories/email-click-event.repository.js';
import { appendUtm, isLifecycleSource, lifecycleUtm } from '../utils/lifecycle-links.util.js';
import { logger } from '../utils/logger.js';

const appUrl     = process.env['APP_URL'] ?? 'https://members.bidbison.com/dashboard';
const demoCalUrl = process.env['DEMO_CALENDAR_URL'] ?? 'https://calendly.com/bidbison-support/30min';

// linkType is baked into the signed token and mapped here to a fixed, allowlisted
// destination — the endpoint never accepts a caller-supplied redirect target, so a
// tampered/forged token can only fail verification, never redirect somewhere unintended.
const DESTINATIONS: Record<ClickLinkType, string> = {
  connect:      appUrl.replace('/dashboard', '/onboarding-user'),
  sample_data:  appUrl.replace('/dashboard', '/sample-preview'),
  call_booking: demoCalUrl,
  activate:     appUrl.replace('/dashboard', '/subscription-plan'),
  dashboard:    appUrl,
};

export const emailTrackController = {
  async click(req: Request, res: Response): Promise<void> {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;
    const fallback = appUrl;

    if (!token) {
      res.redirect(302, fallback);
      return;
    }

    const payload = verifyClickToken(token);
    if (!payload) {
      res.redirect(302, fallback);
      return;
    }

    const base = DESTINATIONS[payload.linkType] ?? fallback;
    // Lifecycle flow emails (flow1_email02 …) carry UTM tags to the destination;
    // the older sequence's sources (email1 …) redirect exactly as before.
    const destination = isLifecycleSource(payload.sourceEmail)
      ? appendUtm(base, lifecycleUtm(payload.sourceEmail))
      : base;

    // Fire-and-forget: never let a tracking-write failure block the user's navigation.
    void emailClickEventRepository.insert(payload.userId, payload.linkType, payload.sourceEmail);
    void userRepository.recordFirstClick(payload.userId, payload.linkType === 'sample_data').catch((err: unknown) => {
      logger.warn(`email-track: recordFirstClick failed userId=${payload.userId}: ${err instanceof Error ? err.message : String(err)}`);
    });

    res.redirect(302, destination);
  },
};
