import { hashPassword, comparePassword } from '../utils/hash.js';
import { generateUserToken, type ImpersonatorRole } from '../utils/auth-token.js';
import { userManagementRepository, type UserSortKey } from '../repositories/user-management.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { dbProvisionerService } from './db-provisioner.service.js';
import { schedulerService } from './scheduler.service.js';
import { sendOtpEmail } from './mail.service.js';
import { agencyAccessService } from './agency-access.service.js';
import { isUserAllowedNow } from '../utils/autopilot-access.util.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { logger } from '../utils/logger.js';
import { stripeClient } from '../lib/stripe.client.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import type { User } from '../models/user.model.js';
import { USER_TYPE, isAgencyUserType } from '../constants/user-types.js';

// ── Helpers ────────────────────────────────────────────────────────────────

export const EMAIL_TAKEN = 'This email is already used by another account. One email can only be used for one account.';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Currency of the admin list's Sales (30d) figure — that of the marketplace it came from. */
export function salesCurrency(user: Pick<User, 'sales_30d_marketplace_id'>): string | null {
  return getMarketplaceById(user.sales_30d_marketplace_id ?? '')?.currency_code ?? null;
}

/** Strip all sensitive/internal fields before sending to client. */
function sanitize(user: User): Record<string, unknown> {
  const {
    password,
    db_name,
    verification_code,
    ...rest
  } = user;
  void password; void db_name; void verification_code;

  return {
    ...rest,
    sales_30d_currency: salesCurrency(user),
    password:                             null,
    db_name:                              null,
    amazon_advertising_client_id:         null,
    amazon_advertising_client_secret:     null,
    amazon_advertising_return_url:        null,
    amazon_advertising_response:          null,
    amazon_advertising_access_token:      null,
    amazon_advertising_refresh_token:     null,
    amazon_advertising_access_token_expiry: null,
    amazon_advertising_token_type:        null,
  };
}

function buildSellerIds(raw?: string): string[] {
  if (!raw) return [];
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

function mapSubUser(u: User) {
  return {
    id:              u.id,
    name:            u.name,
    email:           u.email,
    seller_name:     u.seller_name,
    user_type:       u.user_type,
    contact_no:      u.contact_no,
    pending_reports: u.pending_reports,
    created_at:      u.created_at,
    updated_at:      u.updated_at,
    // The Manage Clients page's Sales (30d) / Products columns: the sales-snapshot sweep's
    // figures (never read from the client's own database here), null when no snapshot yet.
    sales_30d:                 u.sales_30d == null ? null : Number(u.sales_30d),
    sales_30d_currency:        salesCurrency(u),
    sales_30d_marketplace_id:  u.sales_30d_marketplace_id ?? null,
    products_count:            u.products_count ?? null,
    sales_snapshot_at:         u.sales_snapshot_at ?? null,
  };
}

// ── Service ────────────────────────────────────────────────────────────────

export const userManagementService = {
  async listUsers(opts: {
    page?: number;
    pageSize?: number;
    search?: string;
    sortBy?: string;
    sortOrder?: string;
    stripeStatus?: string;
    userType?: number;
    createdFrom?: number;
    createdTo?: number;
    source?: string;
  }) {
    // Run paginated list + global status counts in parallel; fetch mappings
    // only for the current page's agency IDs (avoids a full-table scan).
    const [{ data, total }, stats] = await Promise.all([
      userManagementRepository.findAll({
        page:         opts.page,
        pageSize:     opts.pageSize,
        search:       opts.search,
        sortBy:       opts.sortBy   as UserSortKey | null,
        sortOrder:    opts.sortOrder as 'asc' | 'desc' | null,
        stripeStatus: opts.stripeStatus,
        userType:     opts.userType,
        createdFrom:  opts.createdFrom,
        createdTo:    opts.createdTo,
        source:       opts.source,
        // Agency clients sit under their agency's row; a search, or the "Agency clients"
        // pill, still lists them directly.
        hideAgencyClients: !opts.search?.trim() && opts.stripeStatus !== 'agency_client',
      }),
      userManagementRepository.getStatusCounts(),
    ]);

    const agencyIds = data.map(u => u.id);
    const mappings  = await userManagementRepository.getMappingsByAgencyIds(agencyIds);

    const sellerMap = new Map<number, number[]>();
    for (const m of mappings) {
      if (m.agency_id == null || m.seller_id == null) continue;
      const arr = sellerMap.get(m.agency_id) ?? [];
      arr.push(m.seller_id);
      sellerMap.set(m.agency_id, arr);
    }

    const size        = Math.min(Math.max(1, opts.pageSize ?? 20), 100);
    const currentPage = Math.max(1, opts.page ?? 1);

    const records = data.map(u => ({
      ...sanitize(u),
      seller_ids: (sellerMap.get(u.id) ?? []).map(String),
      serverCredential: null,
      rdsCredential:    null,
    }));

    return {
      records,
      stats,
      pagination: {
        current_page: currentPage,
        per_page:     size,
        totalCount:   total,          // field name matches the rest of the app
        total_pages:  Math.ceil(total / size),
      },
    };
  },

  async exportUsers(opts: {
    search?: string;
    sortBy?: string;
    sortOrder?: string;
    stripeStatus?: string;
    userType?: number;
    createdFrom?: number;
    createdTo?: number;
    source?: string;
  }): Promise<User[]> {
    return userManagementRepository.findAllForExport({
      search:       opts.search,
      sortBy:       opts.sortBy   as UserSortKey | null,
      sortOrder:    opts.sortOrder as 'asc' | 'desc' | null,
      stripeStatus: opts.stripeStatus,
      userType:     opts.userType,
      createdFrom:  opts.createdFrom,
      createdTo:    opts.createdTo,
      source:       opts.source,
    });
  },

  async getSourceStats(): Promise<{ source: string; count: number }[]> {
    return userManagementRepository.getSourceStats();
  },

  async getCountryStats(): Promise<{ country_code: string; count: number }[]> {
    return userManagementRepository.getCountryStats();
  },

  async checkEmail(email: string): Promise<{ is_email: boolean; message: string }> {
    const user = await userManagementRepository.findByEmailNotDeleted(email);
    if (user) {
      return { is_email: false, message: 'This email is already exists.' };
    }
    return { is_email: true, message: 'This email not exists.' };
  },

  async createUser(input: {
    name: string;
    email: string;
    password: string;
    contact_no?: string;
    user_type?: string;
    seller_name?: string;
    company_name?: string;
    seller_id?: string;
    stripe_status?: string;
  }) {
    const existing = await userManagementRepository.findByEmailNotDeleted(input.email);
    if (existing) throw new Error(EMAIL_TAKEN);

    // Admin may set the initial Active/Inactive state at creation (agencies).
    const stripeStatus =
      input.stripe_status === 'inactive' ? 'inactive'
      : input.stripe_status === 'active' ? 'active'
      : undefined;

    const hashedPassword = await hashPassword(input.password);
    const user = await userManagementRepository.create({
      name:          input.name,
      email:         input.email,
      hashedPassword,
      contact_no:    input.contact_no,
      user_type:     input.user_type,
      seller_name:   input.seller_name ?? input.name,
      company_name:  input.company_name,
      stripe_status: stripeStatus,
    });

    // Provision per-user DB, then wire BullMQ recurring jobs.
    // Both are non-fatal — a server restart rescans all provisioned users.
    try {
      await dbProvisionerService.provisionUserDb(user.id, user.name);
      const provisioned = await userManagementRepository.findById(String(user.id));
      if (provisioned?.db_name) {
        schedulerService.registerForUser(String(user.id), provisioned.db_name).catch(() => {});
      }
    } catch {
      // Non-fatal: DB will be provisioned on next login or by retry
    }

    // Map seller IDs if provided
    const sellerIds = buildSellerIds(input.seller_id);
    if (sellerIds.length > 0) {
      await userManagementRepository.addSellerMappings(user.id, sellerIds);
    }

    return sanitize(user);
  },

  async updateUser(id: string, input: {
    name?: string;
    email?: string;
    contact_no?: string;
    country_code?: string | null;
    user_type?: string;
    seller_name?: string;
    company_name?: string;
    seller_id?: string;
    stripe_status?: string;
    email_subscribed?: number;
  }) {
    const user = await userManagementRepository.findById(id);
    if (!user) throw new Error('User not found');

    if (input.stripe_status !== undefined && input.stripe_status !== 'active' && input.stripe_status !== 'inactive') {
      throw new Error("Invalid status. Must be 'active' or 'inactive'.");
    }

    // Email change (admin only — this endpoint sits behind adminMiddleware). Login looks
    // the account up by email, so the new address must be valid and not belong to any
    // other live account. The comparison is case-insensitive, like the column's collation:
    // a case-only edit of the user's own address is allowed.
    let newEmail: string | undefined;
    if (input.email !== undefined) {
      const email = String(input.email).trim();
      if (!EMAIL_RE.test(email) || email.length > 255) throw new Error('Invalid email address.');
      if (email !== user.email) {
        const owner = await userManagementRepository.findByEmailNotDeleted(email);
        if (owner && owner.id !== user.id) throw new Error(EMAIL_TAKEN);
        newEmail = email;
      }
    }

    await userManagementRepository.update(id, {
      name:             input.name,
      email:            newEmail,
      contact_no:       input.contact_no,
      country_code:     input.country_code,
      user_type:        input.user_type,
      seller_name:      input.seller_name,
      company_name:     input.company_name,
      stripe_status:    input.stripe_status,
      email_subscribed: input.email_subscribed,
    });

    // Only rewrite seller mappings when the caller explicitly sent seller_id.
    // (A status-only edit / agency toggle omits it and must NOT clear mappings.)
    if (input.seller_id !== undefined) {
      const sellerIds = buildSellerIds(input.seller_id);
      await userManagementRepository.replaceSellerMappings(id, sellerIds);
    }

    if (newEmail) {
      logger.info(`user-management: email changed for userId=${user.id} (${user.email} → ${newEmail})`);
      // Best-effort: the account change has already landed; a Stripe hiccup must not undo
      // it or fail the request. Stripe's copy only steers where receipts and invoices go.
      if (user.stripe_id) {
        await stripeClient.updateCustomerEmail(user.stripe_id, newEmail).catch((err: unknown) =>
          logger.warn(`user-management: Stripe customer email not updated for userId=${user.id} - ${(err as Error).message}`),
        );
      }
    }

    const updated = await userManagementRepository.findById(id);
    return sanitize(updated!);
  },

  async deleteUser(id: string) {
    const user = await userManagementRepository.findById(id);
    if (!user) throw new Error('User not found');
    await userManagementRepository.softDelete(id);
  },

  async setDefaultMarketplace(userId: string, marketplaceId: string) {
    const user = await userManagementRepository.findById(userId);
    if (!user) throw new Error('User not found');
    await userManagementRepository.setDefaultMarketplace(userId, marketplaceId);
    return { id: userId, default_marketplace: marketplaceId };
  },

  async switchUser(
    targetUserId: string,
    impersonatedBy?: string | number,
    opts?: { impRole?: ImpersonatorRole },
  ) {
    const user = await userManagementRepository.findById(targetUserId);
    if (!user) throw new Error('User not found');

    // Admin impersonation: stamp an `imp` claim so the API keeps full access
    // even when the target agency/account is suspended.
    const tokenOpts = impersonatedBy !== undefined
      ? { impersonatedBy, impRole: opts?.impRole ?? 'admin' as ImpersonatorRole }
      : undefined;
    const token = generateUserToken({ id: user.id, email: user.email }, tokenOpts);
    const agencyState = await agencyAccessService.resolveAccessStateForUser(user);

    // Resolved here as well as on the token refresh, because a switch session never
    // reaches that refresh: PageIndex skips it outright while `isAdmin` is set. Without
    // this the flag is simply absent from user_data, the sidebar reads absent as "no", and
    // an admin inspecting a pilot account cannot see the Autopilot tab the seller can.
    //
    // Resolved for the TARGET user, which is what an admin looking at that account should
    // see — the same answer the seller gets, not the admin's own.
    const autopilotEnabled = await appSettingsRepository.getAutopilotEnabled().catch(() => false);

    const userData = {
      ...sanitize(user),
      login_source: 'switch_user',
      campaign_filter: null,
      is_user_credential: 0,
      agency_state: agencyState,
      autopilot_enabled: autopilotEnabled,
    };

    // Agency (`ROLE_USER` / 2): include first linked seller as sub_user when present
    if (isAgencyUserType(user.user_type)) {
      const sellerIds = await userManagementRepository.getSellerIdsForAgency(user.id);
      if (sellerIds.length > 0) {
        const subUsers = await userManagementRepository.findSellersByIds(sellerIds);
        if (subUsers[0]) {
          const sub = subUsers[0];
          const subToken = generateUserToken({ id: sub.id, email: sub.email }, tokenOpts);
          (userData as Record<string, unknown>)['sub_user'] = {
            id:           sub.id,
            name:         sub.name,
            email:        sub.email,
            seller_name:  sub.seller_name,
            company_name: sub.company_name,
            created_at:   sub.created_at,
            updated_at:   sub.updated_at,
            auth_token:   subToken,
            login_source: 'switch_user',
          };
        }
      }
    }

    return {
      auth_token:      token,
      user_data:       userData,
      serverCredential: null,
      rdsCredential:    null,
    };
  },

  async getAllSubUsers(
    agencyId: string,
    opts: { search?: string; page?: number; pageSize?: number } = {},
  ) {
    const sellerIds = await userManagementRepository.getSellerIdsForAgency(agencyId);

    // Legacy shape (plain array, no `page` param): used by the account-switcher
    // dropdown, which needs the full client list, not a page of it. Keep this
    // untouched so that caller isn't broken by the paginated Manage Account UI.
    if (opts.page === undefined) {
      const subUsers = await userManagementRepository.findSellersByIds(sellerIds);
      let result = subUsers;
      if (opts.search) {
        const s = opts.search.toLowerCase();
        result = subUsers.filter(
          u => u.name.toLowerCase().includes(s) || u.email.toLowerCase().includes(s),
        );
      }
      return result.map(mapSubUser);
    }

    const size        = Math.min(Math.max(1, opts.pageSize ?? 10), 100);
    const currentPage = Math.max(1, opts.page ?? 1);

    if (sellerIds.length === 0) {
      return {
        records: [],
        pagination: { current_page: currentPage, per_page: size, totalCount: 0, total_pages: 0 },
      };
    }

    const { data, total } = await userManagementRepository.findSellersByIdsPaginated(sellerIds, opts);

    return {
      records: data.map(mapSubUser),
      pagination: {
        current_page: currentPage,
        per_page:     size,
        totalCount:   total,
        total_pages:  Math.ceil(total / size),
      },
    };
  },

  async switchSubUser(subUserId: string, parentUserId: string, callerId?: string | number) {
    // Ownership: the caller must be the parent agency, and the sub-user must be
    // one of its mapped clients. Prevents any authenticated user from minting a
    // token for an arbitrary account.
    if (callerId !== undefined && String(callerId) !== String(parentUserId)) {
      throw new Error('Forbidden');
    }
    const mappedSellerIds = await userManagementRepository.getSellerIdsForAgency(parentUserId);
    if (!mappedSellerIds.map(String).includes(String(subUserId))) {
      throw new Error('Forbidden');
    }

    const [subUser, parentUser] = await Promise.all([
      userManagementRepository.findById(subUserId),
      userManagementRepository.findById(parentUserId),
    ]);

    if (!subUser)    throw new Error('Sub-user not found');
    if (!parentUser) throw new Error('Parent user not found');

    const parentToken = generateUserToken({ id: parentUser.id, email: parentUser.email });
    const subToken    = generateUserToken({ id: subUser.id,    email: subUser.email });

    const agencyState = await agencyAccessService.resolveAccessStateForUser(parentUser);
    const parentData  = {
      ...sanitize(parentUser),
      login_source:      'switch_user',
      is_user_credential: 0,
      campaign_filter:   null,
      agency_state:      agencyState,
      sub_user: {
        id:                 subUser.id,
        name:               subUser.name,
        email:              subUser.email,
        seller_name:        subUser.seller_name,
        company_name:       subUser.company_name,
        created_at:         subUser.created_at,
        updated_at:         subUser.updated_at,
        auth_token:         subToken,
        is_user_credential: 0,
      },
    };

    return {
      auth_token:       parentToken,
      user_data:        parentData,
      serverCredential: null,
      rdsCredential:    null,
    };
  },

  async getAllSellers() {
    return userManagementRepository.findAllSellers();
  },

  // ── Agency portal: admin-side agency listing ────────────────────────────────

  /** List agency accounts (user_type = 2) with their client counts. Admin only. */
  async listAgencies(opts: {
    page?: number;
    pageSize?: number;
    search?: string;
    sortBy?: string;
    sortOrder?: string;
    stripeStatus?: string;
  }) {
    const [{ data, total }, mappings] = await Promise.all([
      userManagementRepository.findAll({
        page:         opts.page,
        pageSize:     opts.pageSize,
        search:       opts.search,
        sortBy:       opts.sortBy   as UserSortKey | null,
        sortOrder:    opts.sortOrder as 'asc' | 'desc' | null,
        stripeStatus: opts.stripeStatus,
        userType:     USER_TYPE.ROLE_USER,
      }),
      userManagementRepository.getAllMappings(),
    ]);

    const clientCount = new Map<number, number>();
    for (const m of mappings) {
      clientCount.set(m.agency_id, (clientCount.get(m.agency_id) ?? 0) + 1);
    }

    const size        = Math.min(Math.max(1, opts.pageSize ?? 20), 100);
    const currentPage = Math.max(1, opts.page ?? 1);

    const records = data.map(u => ({
      ...sanitize(u),
      client_count: clientCount.get(u.id) ?? 0,
    }));

    return {
      records,
      pagination: {
        current_page: currentPage,
        per_page:     size,
        totalCount:   total,
        total_pages:  Math.ceil(total / size),
      },
    };
  },

  // ── Agency portal: self-service client management ───────────────────────────

  /** Ensure the given account is an active agency; returns the agency row. */
  async assertActiveAgency(agencyId: string | number): Promise<User> {
    const agency = await userManagementRepository.findById(agencyId);
    if (!agency) throw new Error('Agency not found');
    if (!isAgencyUserType(agency.user_type)) throw new Error('Only agencies can manage clients');
    return agency;
  },

  /**
   * Agency self-service: create a client (seller) account mapped to the agency,
   * provisioned with an internal Pro plan by default.
   */
  async createAgencyClient(input: {
    agencyId: string | number;
    name: string;
    email: string;
    password: string;
    contact_no?: string;
    country_code?: string | null;
    seller_name?: string;
    company_name?: string;
  }) {
    const agency = await this.assertActiveAgency(input.agencyId);

    const existing = await userManagementRepository.findByEmailNotDeleted(input.email);
    if (existing) throw new Error(EMAIL_TAKEN);

    const hashedPassword = await hashPassword(input.password);
    const client = await userManagementRepository.create({
      name:          input.name,
      email:         input.email,
      hashedPassword,
      contact_no:    input.contact_no,
      country_code:  input.country_code,
      user_type:     String(USER_TYPE.ROLE_SELLER),
      seller_name:   input.seller_name ?? input.name,
      company_name:  input.company_name,
    });

    // Provision per-user DB + recurring jobs (mirrors createUser).
    try {
      await dbProvisionerService.provisionUserDb(client.id, client.name);
      const provisioned = await userManagementRepository.findById(String(client.id));
      if (provisioned?.db_name) {
        schedulerService.registerForUser(String(client.id), provisioned.db_name).catch(() => {});
      }
    } catch {
      // Non-fatal — DB will be provisioned on next login or by retry
    }

    // Link the client to the creating agency.
    await userManagementRepository.addSellerMappings(agency.id, [client.id]);

    // Pro by default (internal, no Stripe). Non-fatal.
    try {
      const { subscriptionService } = await import('./subscription.service.js');
      await subscriptionService.provisionManagedProPlan(String(client.id));
    } catch (err) {
      logger.warn(`createAgencyClient: managed Pro provisioning failed for clientId=${client.id}: ${String(err)}`);
    }

    const fresh = await userManagementRepository.findById(String(client.id));
    return sanitize(fresh ?? client);
  },

  /** Agency self-service: update a client's basic profile (ownership enforced). */
  async updateAgencyClient(agencyId: string | number, clientId: string, input: {
    name?: string;
    contact_no?: string;
    country_code?: string | null;
  }) {
    await this.assertOwnsClient(agencyId, clientId);
    await userManagementRepository.update(clientId, {
      name:         input.name,
      contact_no:   input.contact_no,
      country_code: input.country_code,
    });
    const updated = await userManagementRepository.findById(clientId);
    return sanitize(updated!);
  },

  /** Agency self-service: soft-delete a client and remove its mapping (ownership enforced). */
  async deleteAgencyClient(agencyId: string | number, clientId: string) {
    await this.assertOwnsClient(agencyId, clientId);
    await userManagementRepository.removeSellerMapping(agencyId, clientId);
    await userManagementRepository.softDelete(clientId);
  },

  /** Throw unless `clientId` is a client mapped to `agencyId`. */
  async assertOwnsClient(agencyId: string | number, clientId: string): Promise<void> {
    await this.assertActiveAgency(agencyId);
    const mappedSellerIds = await userManagementRepository.getSellerIdsForAgency(agencyId);
    if (!mappedSellerIds.map(String).includes(String(clientId))) {
      throw new Error('Forbidden');
    }
  },

  /**
   * Agency self-service: fully "log in as" one of its clients. Ownership-checked
   * (the client must be mapped to the calling agency). Returns the client's own
   * token + full user_data so the agency operates the client's account exactly
   * like an admin "Switch Account" — no shared sub-user token.
   */
  async agencyLoginAsClient(agencyId: string | number, clientId: string) {
    await this.assertOwnsClient(agencyId, clientId);
    const client = await userManagementRepository.findById(clientId);
    if (!client) throw new Error('Client not found');

    const token = generateUserToken({ id: client.id, email: client.email });
    const agencyState = await agencyAccessService.resolveAccessStateForUser(client);
    return {
      auth_token: token,
      user_data: {
        ...sanitize(client),
        login_source: 'switch_user',
        is_user_credential: 0,
        campaign_filter: null,
        agency_state: agencyState,
      },
    };
  },

  async sendClientInvitationMail(targetUserId: string) {
    const user = await userManagementRepository.findById(targetUserId);
    if (!user) throw new Error('User not found');

    const appUrl = process.env['APP_URL'] ?? 'http://localhost:3000';
    const token = Buffer.from(String(user.id), 'utf8').toString('base64url');
    const invitationUrl = `${appUrl}/callback-ads?token=${token}`;

    await sendOtpEmail(user.email, invitationUrl);
  },

  /** Self-service: update own name / contact_no / country_code (no seller-mapping side-effects). */
  async updateSelfProfile(userId: string, input: { name?: string; contact_no?: string; country_code?: string }) {
    const user = await userManagementRepository.findById(userId);
    if (!user) throw new Error('User not found');

    await userManagementRepository.update(userId, {
      name:         input.name         ?? user.name,
      contact_no:   input.contact_no   ?? (user as Record<string, unknown>)['contact_no'] as string ?? '',
      ...(input.country_code !== undefined ? { country_code: input.country_code } : {}),
    });

    const updated = await userManagementRepository.findById(userId);
    return sanitize(updated!);
  },

  /** Self-service: change own password after verifying the current one. */
  async changeOwnPassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    // Use the raw repo so we have the hashed password column for comparison
    const user = await userRepository.findById(userId);
    if (!user) throw new Error('User not found');
    if (!user.password) throw new Error('No password set for this account');

    const valid = await comparePassword(currentPassword, user.password);
    if (!valid) throw new Error('Current password is incorrect');

    const hashed = await hashPassword(newPassword);
    await userRepository.updatePassword(user.id, hashed);
    return { message: 'Password changed successfully' };
  },
};
