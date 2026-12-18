import { agencyEndpoints } from '@/shared/api/config/endpoints';
import {
  createMockApi,
  createTestStore,
  MockApi,
} from '@/shared/lib/tests/renderWithProviders';

import { fetchX509Signers } from './fetchX509Signers';
import { X509Signer } from '../types/x509Signer';

const signer: X509Signer = {
  id: 'signer-1',
  clientIdPrefix: 'x509_hash',
  fingerprint: 'abcdef',
  isDefault: true,
  expiresInDays: 200,
  expired: false,
};

describe('fetchX509Signers', () => {
  let api: MockApi;
  let demoApi: MockApi;
  let store: ReturnType<typeof createTestStore>;

  beforeEach(() => {
    api = createMockApi();
    demoApi = createMockApi();
    store = createTestStore({}, api, demoApi);
  });

  test('returns the signers the service lists', async () => {
    api.get.mockResolvedValue({ data: [signer] });

    const result = await store.dispatch(fetchX509Signers());

    expect(api.get).toHaveBeenCalledWith(agencyEndpoints.getX509Signers);
    expect(result.payload).toEqual({ signers: [signer] });
  });

  test.each([
    ['an HTML page', '<!doctype html><html></html>'],
    ['an empty answer', undefined],
    ['an object', { message: 'not a list' }],
  ])('treats %s as no signers', async (_label, data) => {
    api.get.mockResolvedValue({ data });

    const result = await store.dispatch(fetchX509Signers());

    expect(fetchX509Signers.fulfilled.match(result)).toBe(true);
    expect(result.payload).toEqual({ signers: [] });
  });

  test('a failed request is rejected without a signer list, and reads the demo API in demo mode', async () => {
    demoApi.get.mockRejectedValue(new Error('Network Error'));

    const result = await store.dispatch(fetchX509Signers({ useDemo: true }));

    expect(api.get).not.toHaveBeenCalled();
    expect(fetchX509Signers.rejected.match(result)).toBe(true);
    expect(result.payload).toBe('failed');
  });
});
