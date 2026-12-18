import { describe, it, expect, vi, beforeEach } from 'vitest';

const inserted: Record<string, unknown>[] = [];
vi.mock('../../config/db.js', () => ({
  db: { insert: () => ({ values: (v: Record<string, unknown>) => { inserted.push(v); return { onDuplicateKeyUpdate: async () => undefined }; } }) },
  pool: {},
}));
const findBySfUserId = vi.fn();
vi.mock('../../repositories/esf-account.repository.js', () => ({ esfAccountRepository: { findBySfUserId: (...a: unknown[]) => findBySfUserId(...a) } }));

import { esfSharedDocumentsService } from '../../services/esf-shared-documents.service.js';

const DOC = 'a'.repeat(24);
const message = (over: Record<string, unknown> = {}) => ({
  id: 'm1', type: 'data.document', seq: 1, createdAt: '2026-12-18T00:00:00Z',
  data: {
    sfUserId: '0f3c2b9e-1a2b-4c3d-8e9f-0123456789ab', type: 'orders', marketplaceId: 'ATVPDKIKX0DER', from: '2026-03-01T08:00:00.000Z', to: '2026-03-02T07:59:59.999Z',
    rows: 12, documentId: DOC, path: `/internal/v1/data/documents/${DOC}`, token: 'x'.repeat(40), expiresAt: '2999-01-01T00:00:00.000Z', gzip: true, ...over,
  },
});

describe('shared documents from eStore Factory', () => {
  beforeEach(() => { inserted.length = 0; findBySfUserId.mockReset(); });

  it('keeps an orders file for the linked account', async () => {
    findBySfUserId.mockResolvedValue({ id: 42, db_name: 'esf_db_x' });
    expect(await esfSharedDocumentsService.receive(message())).toEqual({ stored: true });
    expect(inserted[0]).toMatchObject({ user_id: 42, document_id: DOC, type: 'orders', marketplace_id: 'ATVPDKIKX0DER', rows_count: 12, status: 'pending' });
  });

  it('keeps a listings file too, but not fees (Refunzo reads those)', async () => {
    findBySfUserId.mockResolvedValue({ id: 42, db_name: 'esf_db_x' });
    expect(await esfSharedDocumentsService.receive(message({ type: 'listings' }))).toEqual({ stored: true });
    expect(inserted[0]).toMatchObject({ type: 'listings' });
    expect((await esfSharedDocumentsService.receive(message({ type: 'fees' }))).reason).toBe('type fees is not used');
  });

  it('answers without keeping what Bid Bison does not use', async () => {
    findBySfUserId.mockResolvedValue(undefined);
    expect(await esfSharedDocumentsService.receive(message())).toMatchObject({ stored: false });
    findBySfUserId.mockResolvedValue({ id: 42, db_name: null });
    expect((await esfSharedDocumentsService.receive(message())).reason).toBe('account has no database yet');
    expect((await esfSharedDocumentsService.receive(message({ type: 'inventory' }))).stored).toBe(false);
    expect((await esfSharedDocumentsService.receive(message({ expiresAt: '2020-01-01T00:00:00Z' }))).reason).toBe('expired');
    expect(inserted).toEqual([]);
  });

  it('refuses a malformed message (400, not retried)', async () => {
    await expect(esfSharedDocumentsService.receive(message({ path: '/somewhere/else' }))).rejects.toMatchObject({ status: 400 });
  });
});
