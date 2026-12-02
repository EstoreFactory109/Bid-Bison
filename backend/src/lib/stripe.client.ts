import Stripe from 'stripe';

let stripeInstance: Stripe | null = null;

function getStripe(): Stripe {
  if (stripeInstance) return stripeInstance;

  const secretKey = process.env['STRIPE_SECRET_KEY'];
  if (!secretKey) {
    throw Object.assign(
      new Error('Stripe is not configured. Set STRIPE_SECRET_KEY in environment variables.'),
      { statusCode: 500 },
    );
  }

  stripeInstance = new Stripe(secretKey, {
    apiVersion: '2026-04-22.dahlia',
  });

  return stripeInstance;
}

/** The card on file as shown to the customer (StripeClient.getDefaultCard). */
export interface DefaultCard {
  /** Stripe's brand key: visa, mastercard, amex, discover, ... */
  brand: string;
  last4: string;
  exp_month: number | null;
  exp_year: number | null;
}

/** What resuming a paused subscription really did (StripeClient.resumeAndCollect). */
export interface ResumeResult {
  /** Re-read after the payment attempt: its status is the truth. */
  subscription: Stripe.Subscription;
  /** True only when the subscription is no longer paused. */
  resumed: boolean;
  /** Why it is still paused: a decline code, `authentication_required`, `invoice_open`... */
  reason?: string;
  invoice_id?: string;
  /** Stripe's hosted page where the customer can pay the invoice (3D Secure included). */
  invoice_url?: string | null;
}

export class StripeClient {
  async createCustomer(email: string, name: string): Promise<Stripe.Customer> {
    const stripe = getStripe();
    return stripe.customers.create({ email, name });
  }

  async getCustomer(customerId: string): Promise<Stripe.Customer | Stripe.DeletedCustomer> {
    const stripe = getStripe();
    return stripe.customers.retrieve(customerId);
  }

  async createCheckoutSession(params: {
    customerId: string;
    priceId: string;
    successUrl: string;
    cancelUrl: string;
    trialPeriodDays?: number;
    /**
     * When true (default) the card is collected & authenticated at checkout, so
     * the subscription can auto-charge at trial end. When false, no card is
     * collected (used for the no-card launch offer); since Stripe then cannot
     * auto-charge, the trial pauses the subscription if no card was added.
     */
    collectCard?: boolean;
    /** A Stripe Promotion Code id (promo_...) applied to the subscription (lib/stripe-offers.ts). */
    promotionCodeId?: string;
  }): Promise<Stripe.Checkout.Session> {
    const stripe = getStripe();
    const collectCard = params.collectCard !== false;
    return stripe.checkout.sessions.create({
      customer: params.customerId,
      mode: 'subscription',
      line_items: [{ price: params.priceId, quantity: 1 }],
      ...(params.promotionCodeId ? { discounts: [{ promotion_code: params.promotionCodeId }] } : {}),
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
      // 'always': collect a card even when a trial means $0 is due today, so the
      // subscription can auto-charge at trial end.
      // 'if_required': nothing is due during a trial, so no card is collected.
      payment_method_collection: collectCard ? 'always' : 'if_required',
      ...(params.trialPeriodDays
        ? {
            subscription_data: {
              trial_period_days: params.trialPeriodDays,
              trial_settings: {
                // With a card on file Stripe charges at trial end (cancel only
                // if it somehow went missing). With no card, pause instead so
                // the account survives until the user adds one.
                end_behavior: { missing_payment_method: collectCard ? 'cancel' : 'pause' },
              },
            },
          }
        : {}),
    });
  }

  /** Active Promotion Codes with this customer-facing code, coupon expanded (normally 0 or 1). */
  async listActivePromotionCodes(code: string): Promise<Stripe.PromotionCode[]> {
    const stripe = getStripe();
    const list = await stripe.promotionCodes.list({
      code,
      active: true,
      limit: 10,
      expand: ['data.promotion.coupon'],
    });
    return list.data;
  }

  /** The coupon with this id, or null when Stripe has none. */
  async getCoupon(id: string): Promise<Stripe.Coupon | null> {
    const stripe = getStripe();
    try {
      return await stripe.coupons.retrieve(id);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) return null;
      throw err;
    }
  }

  async createCoupon(params: Stripe.CouponCreateParams): Promise<Stripe.Coupon> {
    return getStripe().coupons.create(params);
  }

  async createPromotionCode(params: Stripe.PromotionCodeCreateParams): Promise<Stripe.PromotionCode> {
    return getStripe().promotionCodes.create(params);
  }

  async deactivatePromotionCode(id: string): Promise<void> {
    await getStripe().promotionCodes.update(id, { active: false });
  }

  async getCheckoutSession(sessionId: string): Promise<Stripe.Checkout.Session> {
    const stripe = getStripe();
    return stripe.checkout.sessions.retrieve(sessionId);
  }

  /**
   * Checkout Session in `setup` mode — collects and authenticates a card without
   * charging it.
   *
   * Used when the user already has a subscription and only needs to attach a
   * payment method: a no-card trialist adding their card during onboarding, or
   * an account whose trial ended and paused. `mode: 'subscription'` cannot be
   * used there, since Stripe would create a second subscription.
   */
  async createSetupCheckoutSession(params: {
    customerId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<Stripe.Checkout.Session> {
    const stripe = getStripe();
    return stripe.checkout.sessions.create({
      customer: params.customerId,
      mode: 'setup',
      payment_method_types: ['card'],
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    });
  }

  async getSetupIntent(setupIntentId: string): Promise<Stripe.SetupIntent> {
    const stripe = getStripe();
    return stripe.setupIntents.retrieve(setupIntentId);
  }

  /**
   * One payment method, for describing a card in a notification ("Visa ending 4242").
   * Cosmetic detail only, so every caller treats a failure as "card unknown" rather
   * than a reason to abandon what it was doing.
   */
  async getPaymentMethod(paymentMethodId: string): Promise<Stripe.PaymentMethod> {
    const stripe = getStripe();
    return stripe.paymentMethods.retrieve(paymentMethodId);
  }

  /**
   * The id of the card Stripe would charge, or null when there is none.
   *
   * Same lookup as hasDefaultPaymentMethod, returning the id instead of a yes/no, for
   * callers that need to describe the card rather than merely know one exists. Kept
   * separate so the boolean's many callers are not made to care about an id.
   */
  async getCustomerDefaultPaymentMethod(customerId: string): Promise<string | null> {
    const stripe = getStripe();
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer.deleted) {
        const pm = customer.invoice_settings?.default_payment_method;
        if (pm) return typeof pm === 'string' ? pm : pm.id;
      }
      const methods = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
      return methods.data[0]?.id ?? null;
    } catch {
      return null;
    }
  }

  /** Whether the customer has any card Stripe could charge. */
  async hasDefaultPaymentMethod(customerId: string): Promise<boolean> {
    const stripe = getStripe();
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer.deleted && customer.invoice_settings?.default_payment_method) return true;
      const methods = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
      return methods.data.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Same check as hasDefaultPaymentMethod, but null when Stripe could not be asked, so a
   * caller that stores the answer never records "no card" during a Stripe outage.
   */
  async cardOnFile(customerId: string): Promise<boolean | null> {
    const stripe = getStripe();
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (customer.deleted) return false;
      if (customer.invoice_settings?.default_payment_method) return true;
      const methods = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
      return methods.data.length > 0;
    } catch (err) {
      // A customer Stripe no longer has (deleted, or from another mode) has no card.
      if ((err as { code?: string })?.code === 'resource_missing') return false;
      return null;
    }
  }

  /**
   * Unix seconds of the customer's first invoice that took money, null when none has.
   * Throws when Stripe cannot be asked. Pages through every paid invoice.
   */
  async firstPaidAt(customerId: string): Promise<number | null> {
    const stripe = getStripe();
    let first: number | null = null;
    for await (const inv of stripe.invoices.list({ customer: customerId, status: 'paid', limit: 100 })) {
      if (!inv.amount_paid || inv.amount_paid <= 0) continue;
      const at = inv.status_transitions?.paid_at ?? inv.created;
      if (at && (first === null || at < first)) first = at;
    }
    return first;
  }

  /**
   * The card Stripe would charge (the customer's default, else their first card), as the
   * billing page shows it: brand, last 4 digits, expiry. Null when there is none or Stripe
   * cannot be asked. One customer read with the payment method expanded.
   */
  async getDefaultCard(customerId: string): Promise<DefaultCard | null> {
    const stripe = getStripe();
    try {
      const customer = await stripe.customers.retrieve(customerId, {
        expand: ['invoice_settings.default_payment_method'],
      });
      let pm: Stripe.PaymentMethod | null = null;
      if (!customer.deleted) {
        const d = customer.invoice_settings?.default_payment_method;
        if (d && typeof d !== 'string') pm = d;
      }
      if (!pm) {
        const methods = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
        pm = methods.data[0] ?? null;
      }
      if (!pm) return null;
      // A default that is not a card (Link, a bank debit) still counts as "on file", as it
      // does for hasDefaultPaymentMethod; it just has no digits to show.
      if (!pm.card) return { brand: pm.type, last4: '', exp_month: null, exp_year: null };
      return {
        brand: pm.card.brand ?? 'card',
        last4: pm.card.last4 ?? '',
        exp_month: pm.card.exp_month ?? null,
        exp_year: pm.card.exp_year ?? null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Same check as hasDefaultPaymentMethod, but null — not false — when Stripe
   * cannot be asked. For callers where "no card" triggers an action (the
   * lifecycle emails nudge card-less users), so an outage must not read as "no card".
   */
  async hasPaymentMethodOrUnknown(customerId: string): Promise<boolean | null> {
    const stripe = getStripe();
    try {
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer.deleted && customer.invoice_settings?.default_payment_method) return true;
      const methods = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
      return methods.data.length > 0;
    } catch {
      return null;
    }
  }

  /**
   * Make `paymentMethodId` the default for both the customer's future invoices
   * and the given subscription, so the next billing attempt actually has a card
   * to charge.
   */
  async setDefaultPaymentMethod(
    customerId: string,
    paymentMethodId: string,
    subscriptionId?: string,
  ): Promise<void> {
    const stripe = getStripe();
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });
    if (subscriptionId) {
      await stripe.subscriptions.update(subscriptionId, {
        default_payment_method: paymentMethodId,
      });
    }
  }

  /**
   * Resume a subscription Stripe paused when its trial ended with no payment
   * method on file (`trial_settings.end_behavior.missing_payment_method:
   * 'pause'`). Billing restarts from now.
   */
  async resumeSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    return (await this.resumeAndCollect(subscriptionId)).subscription;
  }

  /**
   * Resume a paused subscription AND pay the invoice the resume creates.
   *
   * `subscriptions.resume` (billing anchor now) only opens a pending update: it creates the
   * first invoice and keeps the subscription `paused` until that invoice is paid. Stripe did
   * not attempt the payment by itself (Nov 2026, user 370: invoice open, PaymentIntent in
   * `requires_confirmation`, attempt_count 0, account still locked after adding a card), and
   * the resume API takes no `payment_behavior`. So the invoice is paid here, off session, with
   * the default card. The pending update expires after about 23 h if it is never paid.
   *
   * Never throws for a refused payment: the result says what happened, and `subscription` is
   * re-read so its status is the truth (`active`/`trialing` = resumed, `paused` = not).
   */
  async resumeAndCollect(subscriptionId: string): Promise<ResumeResult> {
    const stripe = getStripe();
    const resumed = await stripe.subscriptions.resume(subscriptionId, { billing_cycle_anchor: 'now' });
    if (resumed.status !== 'paused') return { subscription: resumed, resumed: true };

    const invoiceId = typeof resumed.latest_invoice === 'string' ? resumed.latest_invoice : resumed.latest_invoice?.id;
    if (!invoiceId) return { subscription: resumed, resumed: false, reason: 'no_invoice' };

    let invoice = await stripe.invoices.retrieve(invoiceId);
    let reason: string | undefined;
    if (invoice.status === 'open' && invoice.amount_due > 0) {
      try {
        invoice = await stripe.invoices.pay(invoiceId, { off_session: true });
      } catch (err) {
        const e = err as { code?: string; decline_code?: string; message?: string };
        reason = e.decline_code ?? e.code ?? e.message ?? 'payment_failed';
        invoice = await stripe.invoices.retrieve(invoiceId).catch(() => invoice);
      }
    }
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    const ok = subscription.status !== 'paused';
    return {
      subscription,
      resumed: ok,
      ...(ok ? {} : {
        reason: reason ?? `invoice_${invoice.status ?? 'unknown'}`,
        invoice_id: invoiceId,
        // The customer can pay (and pass 3D Secure) here; paying it resumes the subscription.
        invoice_url: invoice.hosted_invoice_url ?? null,
      }),
    };
  }

  /**
   * Create a subscription directly (no Checkout, no card) that starts in a free
   * trial. Used for the no-card launch offer so a new user is trialing the
   * moment they sign up. With no payment method on file, Stripe cannot charge at
   * trial end, so the subscription pauses instead.
   */
  async createTrialSubscription(
    customerId: string,
    priceId: string,
    trialPeriodDays: number,
  ): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    return stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      trial_period_days: trialPeriodDays,
      trial_settings: { end_behavior: { missing_payment_method: 'pause' } },
    });
  }

  async createBillingPortalSession(
    customerId: string,
    returnUrl: string,
  ): Promise<Stripe.BillingPortal.Session> {
    const stripe = getStripe();
    return stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl });
  }

  async getSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    return stripe.subscriptions.retrieve(subscriptionId);
  }

  async listSubscriptions(customerId: string): Promise<Stripe.Subscription[]> {
    const stripe = getStripe();
    const result = await stripe.subscriptions.list({
      customer: customerId,
      status: 'all',
      limit: 10,
    });
    return result.data;
  }

  async cancelSubscription(
    subscriptionId: string,
    atPeriodEnd: boolean,
  ): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    if (atPeriodEnd) {
      return stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
    }
    return stripe.subscriptions.cancel(subscriptionId);
  }

  /**
   * Customer-requested pause: invoices that fall due before `resumesAt` are voided,
   * and Stripe clears the pause itself at `resumesAt`. The subscription stays
   * `active` — unlike the no-card trial pause, which is `status: 'paused'`.
   */
  async pauseCollection(subscriptionId: string, resumesAt: number): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    return stripe.subscriptions.update(subscriptionId, {
      pause_collection: { behavior: 'void', resumes_at: resumesAt },
    });
  }

  /** End a customer-requested pause early. Billing continues on its normal schedule. */
  async clearPauseCollection(subscriptionId: string): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    return stripe.subscriptions.update(subscriptionId, { pause_collection: '' });
  }

  async reactivateSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    return stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false });
  }

  async updateSubscription(
    subscriptionId: string,
    priceId: string,
    prorate = true,
  ): Promise<Stripe.Subscription> {
    const stripe = getStripe();
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    const itemId = sub.items.data[0]?.id;
    if (!itemId) throw new Error('No subscription item found');
    return stripe.subscriptions.update(subscriptionId, {
      items: [{ id: itemId, price: priceId }],
      proration_behavior: prorate ? 'create_prorations' : 'none',
    });
  }

  async getInvoice(invoiceId: string): Promise<Stripe.Invoice> {
    const stripe = getStripe();
    return stripe.invoices.retrieve(invoiceId);
  }

  async getPrice(priceId: string): Promise<Stripe.Price> {
    const stripe = getStripe();
    return stripe.prices.retrieve(priceId);
  }

  async getProduct(productId: string): Promise<Stripe.Product> {
    const stripe = getStripe();
    return stripe.products.retrieve(productId);
  }

  async listPrices(productId?: string): Promise<Stripe.Price[]> {
    const stripe = getStripe();
    const params: Stripe.PriceListParams = { active: true, limit: 100 };
    if (productId) params.product = productId;
    const result = await stripe.prices.list(params);
    return result.data;
  }

  verifyWebhook(payload: string | Buffer, signature: string): Stripe.Event {
    const stripe = getStripe();
    const secret = process.env['STRIPE_WEBHOOK_SECRET'] ?? '';
    return stripe.webhooks.constructEvent(payload, signature, secret);
  }

  async getUpcomingInvoice(customerId: string, subscriptionId?: string): Promise<Record<string, unknown>> {
    const params = new URLSearchParams({ customer: customerId });
    if (subscriptionId) params.set('subscription', subscriptionId);
    const resp = await fetch(`https://api.stripe.com/v1/invoices/upcoming?${params.toString()}`, {
      headers: { Authorization: `Bearer ${process.env['STRIPE_SECRET_KEY'] ?? ''}` },
    });
    if (!resp.ok) {
      const err = await resp.json() as { error?: { message?: string } };
      throw new Error(err.error?.message ?? 'Failed to retrieve upcoming invoice');
    }
    return resp.json() as unknown as Record<string, unknown>;
  }

  async listInvoices(customerId: string, limit = 10): Promise<Stripe.Invoice[]> {
    const stripe = getStripe();
    const result = await stripe.invoices.list({ customer: customerId, limit });
    return result.data;
  }

  /** Keeps receipts and invoices going to the account's current address. */
  async updateCustomerEmail(customerId: string, email: string): Promise<void> {
    const stripe = getStripe();
    await stripe.customers.update(customerId, { email });
  }

  async attachPaymentMethod(customerId: string, paymentMethodId: string): Promise<void> {
    const stripe = getStripe();
    await stripe.paymentMethods.attach(paymentMethodId, { customer: customerId });
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: paymentMethodId },
    });
  }
}

export const stripeClient = new StripeClient();
