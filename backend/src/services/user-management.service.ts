import { hashPassword, comparePassword } from '../utils/hash.js';
import { generateUserToken } from '../utils/auth-token.js';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { dbProvisionerService } from './db-provisioner.service.js';
import { schedulerService } from './scheduler.service.js';
import { sendOtpEmail } from './mail.service.js';
import type { User } from '../models/user.model.js';
import { isAgencyUserType } from '../constants/user-types.js';

// ── Helpers ────────────────────────────────────────────────────────────────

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

// ── Service ────────────────────────────────────────────────────────────────

export const userManagementService = {
  async listUsers(opts: {
    page?: number;
    pageSize?: number;
    search?: string;
    sortBy?: string;
    sortOrder?: string;
    stripeStatus?: string;
  }) {
    // Run paginated list + global status counts + seller mappings in parallel
    const [{ data, total }, stats, mappings] = await Promise.all([
      userManagementRepository.findAll({
        page:         opts.page,
        pageSize:     opts.pageSize,
        search:       opts.search,
        sortBy:       opts.sortBy   as 'updated_at' | 'pending_reports' | 'stripe_status' | 'created_at' | null,
        sortOrder:    opts.sortOrder as 'asc' | 'desc' | null,
        stripeStatus: opts.stripeStatus,
      }),
      userManagementRepository.getStatusCounts(),
      userManagementRepository.getAllMappings(),
    ]);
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
  }) {
    const existing = await userManagementRepository.findByEmailNotDeleted(input.email);
    if (existing) throw new Error('Email address already exists.');

    const hashedPassword = await hashPassword(input.password);
    const user = await userManagementRepository.create({
      name:          input.name,
      email:         input.email,
      hashedPassword,
      contact_no:    input.contact_no,
      user_type:     input.user_type,
      seller_name:   input.seller_name ?? input.name,
      company_name:  input.company_name,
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
    contact_no?: string;
    country_code?: string | null;
    user_type?: string;
    seller_name?: string;
    company_name?: string;
    seller_id?: string;
    stripe_status?: string;
  }) {
    const user = await userManagementRepository.findById(id);
    if (!user) throw new Error('User not found');

    if (input.stripe_status !== undefined && input.stripe_status !== 'active' && input.stripe_status !== 'inactive') {
      throw new Error("Invalid status. Must be 'active' or 'inactive'.");
    }

    await userManagementRepository.update(id, {
      name:          input.name,
      contact_no:    input.contact_no,
      country_code:  input.country_code,
      user_type:     input.user_type,
      seller_name:   input.seller_name,
      company_name:  input.company_name,
      stripe_status: input.stripe_status,
    });

    const sellerIds = buildSellerIds(input.seller_id);
    await userManagementRepository.replaceSellerMappings(id, sellerIds);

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

  async switchUser(targetUserId: string) {
    const user = await userManagementRepository.findById(targetUserId);
    if (!user) throw new Error('User not found');

    const token = generateUserToken({ id: user.id, email: user.email });
    const userData = { ...sanitize(user), login_source: 'switch_user', campaign_filter: null, is_user_credential: 0 };

    // Agency (`ROLE_USER` / 2): include first linked seller as sub_user when present
    if (isAgencyUserType(user.user_type)) {
      const sellerIds = await userManagementRepository.getSellerIdsForAgency(user.id);
      if (sellerIds.length > 0) {
        const subUsers = await userManagementRepository.findSellersByIds(sellerIds);
        if (subUsers[0]) {
          const sub = subUsers[0];
          const subToken = generateUserToken({ id: sub.id, email: sub.email });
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

  async getAllSubUsers(agencyId: string, search?: string) {
    const sellerIds = await userManagementRepository.getSellerIdsForAgency(agencyId);
    const subUsers  = await userManagementRepository.findSellersByIds(sellerIds);

    let result = subUsers;
    if (search) {
      const s = search.toLowerCase();
      result = subUsers.filter(
        u => u.name.toLowerCase().includes(s) || u.email.toLowerCase().includes(s),
      );
    }

    return result.map(u => ({
      id:              u.id,
      name:            u.name,
      email:           u.email,
      seller_name:     u.seller_name,
      user_type:       u.user_type,
      contact_no:      u.contact_no,
      pending_reports: u.pending_reports,
      created_at:      u.created_at,
      updated_at:      u.updated_at,
    }));
  },

  async switchSubUser(subUserId: string, parentUserId: string) {
    const [subUser, parentUser] = await Promise.all([
      userManagementRepository.findById(subUserId),
      userManagementRepository.findById(parentUserId),
    ]);

    if (!subUser)    throw new Error('Sub-user not found');
    if (!parentUser) throw new Error('Parent user not found');

    const parentToken = generateUserToken({ id: parentUser.id, email: parentUser.email });
    const subToken    = generateUserToken({ id: subUser.id,    email: subUser.email });

    const parentData  = {
      ...sanitize(parentUser),
      login_source:      'switch_user',
      is_user_credential: 0,
      campaign_filter:   null,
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

  async sendClientInvitationMail(targetUserId: string) {
    const user = await userManagementRepository.findById(targetUserId);
    if (!user) throw new Error('User not found');

    const appUrl = process.env['APP_URL'] ?? 'http://localhost:3000';
    const token = Buffer.from(String(user.id), 'utf8').toString('base64url');
    const invitationUrl = `${appUrl}/callback-ads?token=${token}`;

    await sendOtpEmail(user.email, invitationUrl);
  },

  /** Self-service: update own name / contact_no (no seller-mapping side-effects). */
  async updateSelfProfile(userId: string, input: { name?: string; contact_no?: string }) {
    const user = await userManagementRepository.findById(userId);
    if (!user) throw new Error('User not found');

    await userManagementRepository.update(userId, {
      name:       input.name       ?? user.name,
      contact_no: input.contact_no ?? (user as Record<string, unknown>)['contact_no'] as string ?? '',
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
