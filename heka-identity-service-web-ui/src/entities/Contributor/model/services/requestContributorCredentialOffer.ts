import { createAsyncThunk } from '@reduxjs/toolkit';

import { ThunkConfig } from '@/app/providers/StoreProvider';
import { agencyEndpoints } from '@/shared/api/config/endpoints';
import { handleError } from '@/shared/api/utils/error';

import { ContributorCredentialOffer } from '../types/contributor';

export const requestContributorCredentialOffer = createAsyncThunk<
  ContributorCredentialOffer,
  void,
  ThunkConfig<string>
>('contributor/requestCredentialOffer', async (_, thunkAPI) => {
  const { extra, rejectWithValue, dispatch } = thunkAPI;

  try {
    const response = await extra.agencyApi.post<ContributorCredentialOffer>(
      agencyEndpoints.contributorCredentialOffer,
    );
    return response.data;
  } catch (error) {
    return handleError(error, rejectWithValue, dispatch);
  }
});
