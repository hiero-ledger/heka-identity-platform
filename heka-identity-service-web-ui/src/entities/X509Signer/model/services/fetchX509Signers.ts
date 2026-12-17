import { createAsyncThunk } from '@reduxjs/toolkit';
import { AxiosInstance } from 'axios';

import { ThunkConfig } from '@/app/providers/StoreProvider';
import { X509Signer } from '@/entities/X509Signer/model/types/x509Signer';
import { agencyEndpoints } from '@/shared/api/config/endpoints';

export interface FetchX509SignersParams {
  useDemo?: boolean;
}

export interface FetchX509SignersResult {
  signers: Array<X509Signer>;
}

/**
 * List the verifier's X.509 signers to populate the DC API signer picker.
 *
 * Any failure (a network error, an error status) rejects with `'failed'`, and the step then offers no
 * X.509 signer: the request is signed with the build-time default signer or the verifier DID. It does
 * not go through `handleError`: the list is optional, so a failure to read it raises no toast.
 */
export const fetchX509Signers = createAsyncThunk<
  FetchX509SignersResult,
  FetchX509SignersParams | void,
  ThunkConfig<string>
>('x509Signer/list', async (params, thunkAPI) => {
  const { extra, rejectWithValue } = thunkAPI;

  try {
    const api = params?.useDemo ? extra.agencyDemoApi : extra.agencyApi;
    return await getX509Signers(api);
  } catch {
    return rejectWithValue('failed');
  }
});

export const getX509Signers = async (
  api: AxiosInstance,
): Promise<FetchX509SignersResult> => {
  const response = await api.get<Array<X509Signer>>(
    agencyEndpoints.getX509Signers,
  );

  // A body that is not a list (a proxy's error page, an empty answer) counts as "no signers"
  return { signers: Array.isArray(response.data) ? response.data : [] };
};
