import { esfDataStateService } from '../services/esf-data-state.service.js';
import type { Request, Response } from 'express';
import { InternalRequestError, internalProvisioningService } from '../services/internal-provisioning.service.js';
import { firstFetchStatusService } from '../services/first-fetch-status.service.js';
import { esfSharedDocumentsService } from '../services/esf-shared-documents.service.js';
import { esfSharedAdsService } from '../services/esf-shared-ads.service.js';
import { esfAdsRowsService } from '../services/esf-ads-rows.service.js';
import { esfAdsProductService } from '../services/esf-ads-product.service.js';
import { logger } from '../utils/logger.js';

/**
 * Calls from eStore Factory (routes/internal.routes.ts). Answers in the shape eStore Factory's worker reads:
 * 2xx = done; 400/403/409 = refused for good (not retried); 425 and 5xx = try again later.
 * Bodies carry Amazon refresh tokens: never log req.body.
 */
function fail(res: Response, err: unknown, what: string): void {
  if (err instanceof InternalRequestError) {
    res.status(err.status).json({ message: err.message });
    return;
  }
  logger.error(`internal: ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
  res.status(500).json({ message: 'Internal error' });
}

export const internalController = {
  async provisionAccount(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.provisionAccount(req.body) });
    } catch (err) {
      fail(res, err, 'account push');
    }
  },

  async billingState(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.applyBillingState(req.body) });
    } catch (err) {
      fail(res, err, 'billing state');
    }
  },

  /** "Is this person still on a Bid Bison subscription of their own?" Asked before eStore Factory starts a plan. */
  async checkAccount(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.checkSelfServe(req.body) });
    } catch (err) {
      fail(res, err, 'account check');
    }
  },

  /** "Has this person's first Amazon fetch arrived?" eStore Factory keeps Open tool locked until it answers ready. */
  async dataStatus(req: Request, res: Response): Promise<void> {
    try {
      const sfUserId = typeof req.body?.sfUserId === 'string' ? req.body.sfUserId.trim() : '';
      if (!sfUserId || sfUserId.length > 64) {
        res.status(400).json({ message: 'sfUserId is required' });
        return;
      }
      const status = await firstFetchStatusService.forSfUser(sfUserId);
      if (!status) {
        res.status(404).json({ message: 'No account for this person' });
        return;
      }
      res.json({ data: status });
    } catch (err) {
      fail(res, err, 'data status');
    }
  },

  /** The accounts moving to eStore Factory's sign-in, a page at a time. The answer carries password hashes: never log it. */
  async exportAccounts(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.exportAccounts(req.body) });
    } catch (err) {
      fail(res, err, 'account export');
    }
  },

  /** Links a moved account to its eStore Factory person; billing stays as it is. */
  async linkAccount(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.linkAccount(req.body) });
    } catch (err) {
      fail(res, err, 'account link');
    }
  },

  /** eStore Factory deleted the person: a data-only account stops being fetched. */
  async closeAccount(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.closeAccount(req.body) });
    } catch (err) {
      fail(res, err, 'account close');
    }
  },

  /** eStore Factory starts or stops serving a linked account (users.esf_served_at). */
  async setServed(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.setServed(req.body) });
    } catch (err) {
      fail(res, err, 'served mark');
    }
  },

  /** A moved customer's Amazon connections. The answer carries refresh tokens: never logged. */
  async exportConnections(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await internalProvisioningService.exportConnections(req.body) });
    } catch (err) {
      fail(res, err, 'connections export');
    }
  },

  /** eStore Factory's end-to-end check (outbox -> worker -> signed call). */
  /** A report eStore Factory already fetched from Amazon (services/esf-shared-documents.service.ts). Never log the body: it carries a download token. */
  async sharedDocument(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await esfSharedDocumentsService.receive(req.body) });
    } catch (err) {
      fail(res, err, 'shared document');
    }
  },

  /** The shared "data up to" day and windows for a seller's marketplace (services/esf-data-state.service.ts). */
  async dataState(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await esfDataStateService.receive(req.body) });
    } catch (err) {
      fail(res, err, 'data state');
    }
  },

  /** The Ads campaign reports Bid Bison already has for a profile and days (services/esf-shared-ads.service.ts). Read only. */
  async adsReports(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await esfSharedAdsService.adsReports(req.body) });
    } catch (err) {
      fail(res, err, 'shared ads reports');
    }
  },

  /** The Ads rows Bid Bison stored, for eStore Factory to read instead of fetching them again (services/esf-ads-rows.service.ts). Read only. */
  async adsRows(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await esfAdsRowsService.adsRows(req.body) });
    } catch (err) {
      fail(res, err, 'ads rows');
    }
  },

  /** Per-product Ads numbers summed by the keys asked, for eStore Factory (services/esf-ads-product.service.ts). Read only. */
  async adsProductGroups(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await esfAdsProductService.productGroups(req.body) });
    } catch (err) {
      fail(res, err, 'ads product groups');
    }
  },

  async ping(_req: Request, res: Response): Promise<void> {
    res.json({ data: { ok: true } });
  },
};
