import { describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: { post: vi.fn(async () => { await new Promise((r) => setTimeout(r, 10)); return { data: { access_token: 'tok', expires_in: 3600 } }; }) } }));

import axios from 'axios';
import { getLwaToken } from '../../api/lwaAuth';

describe('LWA token: requests sent together share one refresh', () => {
  it('calls LWA once for many parallel requests, then serves the cache', async () => {
    const tokens = await Promise.all(Array.from({ length: 20 }, () => getLwaToken('cid-single', 'sec', 'refresh-token-single-flight')));
    expect(new Set(tokens)).toEqual(new Set(['tok']));
    expect(axios.post).toHaveBeenCalledTimes(1);
    await getLwaToken('cid-single', 'sec', 'refresh-token-single-flight');
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
});
