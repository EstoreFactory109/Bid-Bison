import { beforeEach, describe, expect, it } from 'vitest';
import { accountScopeOf, readForAccount, writeForAccount } from '../../core/report/accountScope';

describe('account-scoped saved filters', () => {
  beforeEach(() => localStorage.clear());

  it('reads a value back only for the account it was saved for', () => {
    const kulture = accountScopeOf({ user_data: JSON.stringify({ id: 10 }), selected_account: JSON.stringify({ value: 'p1' }) });
    const thatMouse = accountScopeOf({ user_data: JSON.stringify({ id: 593 }), selected_account: JSON.stringify({ value: 'p2' }) });
    expect(kulture).not.toBe(thatMouse);
    writeForAccount('campaign_list_filters', kulture, { campaign_name: 'All' });
    expect(readForAccount('campaign_list_filters', kulture)).toEqual({ campaign_name: 'All' });
    expect(readForAccount('campaign_list_filters', thatMouse)).toBeNull();
  });

  it('another header account or agency client of the same user is another scope', () => {
    const a = accountScopeOf({ user_data: JSON.stringify({ id: 1 }), selected_account: JSON.stringify({ value: 'p1' }) });
    const b = accountScopeOf({ user_data: JSON.stringify({ id: 1 }), selected_account: JSON.stringify({ value: 'p2' }) });
    const c = accountScopeOf({ user_data: JSON.stringify({ id: 1 }), selected_sub_user: 'Client B', selected_account: JSON.stringify({ value: 'p1' }) });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it('a value saved before scoping (no scope) or unreadable reads as nothing', () => {
    localStorage.setItem('campaign_list_filters', JSON.stringify({ campaign_name: 'All' }));
    expect(readForAccount('campaign_list_filters', '1||p1')).toBeNull();
    localStorage.setItem('campaign_list_filters', '{broken');
    expect(readForAccount('campaign_list_filters', '1||p1')).toBeNull();
  });
});
