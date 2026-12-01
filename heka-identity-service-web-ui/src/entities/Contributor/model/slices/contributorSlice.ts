import { PayloadAction } from '@reduxjs/toolkit';

import { buildSlice } from '@/shared/lib/store';

import { getContributorOnboardingStatus } from '../services/getContributorOnboardingStatus';
import { requestContributorCredentialOffer } from '../services/requestContributorCredentialOffer';
import { requestContributorGpgChallenge } from '../services/requestContributorGpgChallenge';
import { startGithubLink } from '../services/startGithubLink';
import { unlinkGithub } from '../services/unlinkGithub';
import { verifyContributorGpgChallenge } from '../services/verifyContributorGpgChallenge';
import { ContributorSchema, OnboardingStep } from '../types/contributor';

const initialState: ContributorSchema = {
  currentStep: OnboardingStep.LinkGithub,
  completedSteps: [],
  githubLinked: false,
  githubUsername: null,
  githubAccountId: null,
  activeChallenge: null,
  verificationResult: null,
  binding: null,
  isLoading: false,
  error: null,
};

export const contributorSlice = buildSlice({
  name: 'contributor',
  initialState,
  reducers: {
    setCurrentStep(state, action: PayloadAction<OnboardingStep>) {
      state.currentStep = action.payload;
    },
    markStepCompleted(state, action: PayloadAction<OnboardingStep>) {
      if (!state.completedSteps.includes(action.payload)) {
        state.completedSteps.push(action.payload);
      }
      state.error = null;
    },
    setGithubLinked(
      state,
      action: PayloadAction<{
        githubAccountId: string;
        githubUsername: string;
      }>,
    ) {
      state.githubLinked = true;
      state.githubAccountId = action.payload.githubAccountId;
      state.githubUsername = action.payload.githubUsername;
    },
    clearError(state) {
      state.error = null;
    },
    resetOnboarding() {
      return initialState;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(startGithubLink.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(startGithubLink.fulfilled, (state) => {
        state.isLoading = false;
      })
      .addCase(startGithubLink.rejected, (state, action) => {
        state.isLoading = false;
        state.error =
          action.payload ?? 'Failed to start GitHub account linking';
      });

    builder
      .addCase(getContributorOnboardingStatus.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(getContributorOnboardingStatus.fulfilled, (state, action) => {
        const isGithubLinked =
          action.payload.verificationStatus === 'GitHubConnected' ||
          action.payload.verificationStatus === 'GpgVerified';
        const isGpgVerified =
          action.payload.verificationStatus === 'GpgVerified';

        state.isLoading = false;
        state.githubLinked = isGithubLinked;
        state.githubAccountId = action.payload.binding?.githubAccountId ?? null;
        state.githubUsername = action.payload.binding?.githubUsername ?? null;
        state.binding = action.payload.binding ?? null;
        if (
          isGithubLinked &&
          !state.completedSteps.includes(OnboardingStep.LinkGithub)
        ) {
          state.completedSteps.push(OnboardingStep.LinkGithub);
        }
        if (isGithubLinked && state.currentStep === OnboardingStep.LinkGithub) {
          state.currentStep = OnboardingStep.RequestChallenge;
        }
        if (
          isGpgVerified &&
          !state.completedSteps.includes(OnboardingStep.RequestChallenge)
        ) {
          state.completedSteps.push(OnboardingStep.RequestChallenge);
        }
        if (
          isGpgVerified &&
          !state.completedSteps.includes(OnboardingStep.Sign)
        ) {
          state.completedSteps.push(OnboardingStep.Sign);
        }
        if (isGpgVerified) {
          state.currentStep = OnboardingStep.ReceiveCredential;
        }
      })
      .addCase(getContributorOnboardingStatus.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'Failed to fetch onboarding status';
      });

    builder
      .addCase(requestContributorGpgChallenge.pending, (state) => {
        state.isLoading = true;
        state.error = null;
        state.activeChallenge = null;
      })
      .addCase(requestContributorGpgChallenge.fulfilled, (state, action) => {
        state.isLoading = false;
        state.activeChallenge = action.payload;
        if (!state.completedSteps.includes(OnboardingStep.RequestChallenge)) {
          state.completedSteps.push(OnboardingStep.RequestChallenge);
        }
        state.currentStep = OnboardingStep.Sign;
      })
      .addCase(requestContributorGpgChallenge.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'Failed to request GPG challenge';
      });

    builder
      .addCase(verifyContributorGpgChallenge.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(verifyContributorGpgChallenge.fulfilled, (state, action) => {
        state.isLoading = false;
        state.verificationResult = action.payload;
        if (action.payload.verified) {
          if (!state.completedSteps.includes(OnboardingStep.Sign)) {
            state.completedSteps.push(OnboardingStep.Sign);
          }
          state.currentStep = OnboardingStep.ReceiveCredential;
        } else {
          state.error =
            action.payload.message ?? 'GPG signature verification failed';
        }
      })
      .addCase(verifyContributorGpgChallenge.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'GPG challenge verification failed';
      });

    builder
      .addCase(requestContributorCredentialOffer.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(requestContributorCredentialOffer.fulfilled, (state) => {
        state.isLoading = false;
      })
      .addCase(requestContributorCredentialOffer.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'Failed to request a credential offer';
      });

    builder
      .addCase(unlinkGithub.pending, (state) => {
        state.isLoading = true;
        state.error = null;
      })
      .addCase(unlinkGithub.fulfilled, (state) => {
        state.isLoading = false;
      })
      .addCase(unlinkGithub.rejected, (state, action) => {
        state.isLoading = false;
        state.error = action.payload ?? 'Failed to unlink the GitHub account';
      });
  },
});

export const { reducer: contributorReducer, actions: contributorActions } =
  contributorSlice;
