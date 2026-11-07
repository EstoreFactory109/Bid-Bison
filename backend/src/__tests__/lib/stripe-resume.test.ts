import { beforeEach, describe, expect, it, vi } from 'vitest';

// A paused subscription resumed with billing anchor "now" stays paused behind a pending
// update until the invoice the resume opens is paid. Nothing paid it (user 370, Nov 2026),
// so resumeAndCollect pays it and reports what really happened.

const api = {
  resume: vi.fn(),
  retrieveSub: vi.fn(),
  retrieveInv: vi.fn(),
  pay: vi.fn(),
};

vi.mock('stripe', () => ({
  default: class {
    subscriptions = { resume: api.resume, retrieve: api.retrieveSub };
    invoices = { retrieve: api.retrieveInv, pay: api.pay };
  },
}));

const { StripeClient } = await import('../../lib/stripe.client.js');

const sub = (status: string) => ({ id: 'sub_1', status, latest_invoice: 'in_1' });
const inv = (status: string) => ({ id: 'in_1', status, amount_due: 9900, hosted_invoice_url: 'https://pay/in_1' });

describe('StripeClient.resumeAndCollect', () => {
  beforeEach(() => {
    process.env['STRIPE_SECRET_KEY'] = 'sk_test_x';
    for (const f of Object.values(api)) f.mockReset();
  });

  it('pays the invoice the resume opened, then reports the subscription as resumed', async () => {
    api.resume.mockResolvedValue(sub('paused'));
    api.retrieveInv.mockResolvedValue(inv('open'));
    api.pay.mockResolvedValue(inv('paid'));
    api.retrieveSub.mockResolvedValue(sub('active'));

    const r = await new StripeClient().resumeAndCollect('sub_1');

    expect(api.resume).toHaveBeenCalledWith('sub_1', { billing_cycle_anchor: 'now' });
    expect(api.pay).toHaveBeenCalledWith('in_1', { off_session: true });
    expect(r.resumed).toBe(true);
    expect(r.subscription.status).toBe('active');
  });

  it('does not pay anything when the resume already made it live', async () => {
    api.resume.mockResolvedValue(sub('active'));

    const r = await new StripeClient().resumeAndCollect('sub_1');

    expect(api.pay).not.toHaveBeenCalled();
    expect(r.resumed).toBe(true);
  });

  it('a refused card leaves it paused and says why, with the page to pay on', async () => {
    api.resume.mockResolvedValue(sub('paused'));
    api.retrieveInv.mockResolvedValueOnce(inv('open')).mockResolvedValueOnce(inv('open'));
    api.pay.mockRejectedValue(Object.assign(new Error('Your card requires authentication'), { code: 'authentication_required' }));
    api.retrieveSub.mockResolvedValue(sub('paused'));

    const r = await new StripeClient().resumeAndCollect('sub_1');

    expect(r.resumed).toBe(false);
    expect(r.reason).toBe('authentication_required');
    expect(r.invoice_url).toBe('https://pay/in_1');
  });

  it('resumeSubscription keeps its old shape: the subscription, re-read', async () => {
    api.resume.mockResolvedValue(sub('paused'));
    api.retrieveInv.mockResolvedValue(inv('open'));
    api.pay.mockResolvedValue(inv('paid'));
    api.retrieveSub.mockResolvedValue(sub('active'));

    const s = await new StripeClient().resumeSubscription('sub_1');

    expect(s.status).toBe('active');
  });
});
