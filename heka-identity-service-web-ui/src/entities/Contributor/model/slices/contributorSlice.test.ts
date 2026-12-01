import { createTestStore } from '@/shared/lib/tests/renderWithProviders';

import { contributorActions, contributorReducer } from './contributorSlice';
import {
  getContributorActiveChallenge,
  getContributorBinding,
  getContributorCompletedSteps,
  getContributorError,
  getContributorGithubLinked,
  getContributorGithubUsername,
  getContributorIsLoading,
  getContributorStep,
} from '../selectors/contributorSelectors';
import { getContributorOnboardingStatus } from '../services/getContributorOnboardingStatus';
import { requestContributorCredentialOffer } from '../services/requestContributorCredentialOffer';
import { requestContributorGpgChallenge } from '../services/requestContributorGpgChallenge';
import { startGithubLink } from '../services/startGithubLink';
import { unlinkGithub } from '../services/unlinkGithub';
import { verifyContributorGpgChallenge } from '../services/verifyContributorGpgChallenge';
import {
  ContributorBinding,
  ContributorGpgChallenge,
  ContributorOnboardingStatus,
  ContributorSchema,
  OnboardingStep,
} from '../types/contributor';

const initial = (): ContributorSchema =>
  contributorReducer(undefined, { type: 'init' });

const linkedBinding: ContributorBinding = {
  githubAccountId: '583231',
  githubUsername: 'octocat',
  walletId: 'wallet-1',
  linkedAt: '2025-12-31T00:00:00.000Z',
  updatedAt: '2025-12-31T00:00:00.000Z',
};

const binding: ContributorBinding = {
  githubAccountId: '583231',
  githubUsername: 'octocat',
  walletId: 'wallet-1',
  gpgFingerprint: 'ABCD',
  verifiedAt: '2026-01-01T00:00:00.000Z',
  linkedAt: '2025-12-31T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const challenge: ContributorGpgChallenge = {
  challengeId: 'challenge-1',
  nonce: 'nonce-1',
  expiresAt: '2026-01-01T00:05:00.000Z',
  githubUsername: 'octocat',
  githubAccountId: '583231',
};

const status = (
  overrides: Partial<ContributorOnboardingStatus>,
): ContributorOnboardingStatus => ({
  verificationStatus: 'NotConnected',
  auditEvents: [],
  ...overrides,
});

const verifyArgs = { challengeId: 'challenge-1', signature: 'sig' };

describe('contributorSlice', () => {
  test('starts at the first step with nothing linked', () => {
    expect(initial()).toEqual({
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
    });
  });

  test('a user without a linked GitHub account stays on the first step', () => {
    const state = contributorReducer(
      initial(),
      getContributorOnboardingStatus.fulfilled(status({}), 'r'),
    );

    expect(state.currentStep).toBe(OnboardingStep.LinkGithub);
    expect(state.completedSteps).toEqual([]);
    expect(state.githubLinked).toBe(false);
  });

  test('a linked GitHub account moves the wizard to the challenge step', () => {
    const state = contributorReducer(
      initial(),
      getContributorOnboardingStatus.fulfilled(
        status({
          verificationStatus: 'GitHubConnected',
          binding: linkedBinding,
        }),
        'r',
      ),
    );

    expect(state).toMatchObject({
      currentStep: OnboardingStep.RequestChallenge,
      completedSteps: [OnboardingStep.LinkGithub],
      githubLinked: true,
      githubAccountId: '583231',
      githubUsername: 'octocat',
      binding: linkedBinding,
    });
  });

  test('a verified GPG key moves the wizard to the credential step, with the binding', () => {
    const state = contributorReducer(
      initial(),
      getContributorOnboardingStatus.fulfilled(
        status({ verificationStatus: 'GpgVerified', binding }),
        'r',
      ),
    );

    expect(state).toMatchObject({
      currentStep: OnboardingStep.ReceiveCredential,
      completedSteps: [
        OnboardingStep.LinkGithub,
        OnboardingStep.RequestChallenge,
        OnboardingStep.Sign,
      ],
      githubLinked: true,
      githubAccountId: '583231',
      githubUsername: 'octocat',
      binding,
    });
  });

  test('a new challenge becomes active and moves the wizard to the sign step', () => {
    let state = contributorReducer(
      initial(),
      requestContributorGpgChallenge.pending('r'),
    );
    expect(state.isLoading).toBe(true);

    state = contributorReducer(
      state,
      requestContributorGpgChallenge.fulfilled(challenge, 'r'),
    );

    expect(state).toMatchObject({
      isLoading: false,
      activeChallenge: challenge,
      currentStep: OnboardingStep.Sign,
      completedSteps: [OnboardingStep.RequestChallenge],
    });
  });

  test('an accepted signature moves to the credential step and keeps the binding until the status refreshes it', () => {
    const linked: ContributorBinding = {
      ...binding,
      gpgFingerprint: undefined,
      verifiedAt: undefined,
    };
    const state = contributorReducer(
      {
        ...initial(),
        currentStep: OnboardingStep.Sign,
        activeChallenge: challenge,
        binding: linked,
      },
      verifyContributorGpgChallenge.fulfilled(
        { verified: true, message: 'Verified', gpgFingerprint: 'ABCD' },
        'r',
        verifyArgs,
      ),
    );

    expect(state).toMatchObject({
      currentStep: OnboardingStep.ReceiveCredential,
      completedSteps: [OnboardingStep.Sign],
      binding: linked,
      error: null,
    });
  });

  test('a rejected signature keeps the sign step and records the reason', () => {
    const state = contributorReducer(
      {
        ...initial(),
        currentStep: OnboardingStep.Sign,
        activeChallenge: challenge,
      },
      verifyContributorGpgChallenge.fulfilled(
        { verified: false, message: 'Signature does not match' },
        'r',
        verifyArgs,
      ),
    );

    expect(state.currentStep).toBe(OnboardingStep.Sign);
    expect(state.error).toBe('Signature does not match');
  });

  test.each([
    ['startGithubLink', startGithubLink.rejected(null, 'r', undefined, 'm1')],
    [
      'getContributorOnboardingStatus',
      getContributorOnboardingStatus.rejected(null, 'r', undefined, 'm1'),
    ],
    [
      'requestContributorGpgChallenge',
      requestContributorGpgChallenge.rejected(null, 'r', undefined, 'm1'),
    ],
    [
      'verifyContributorGpgChallenge',
      verifyContributorGpgChallenge.rejected(null, 'r', verifyArgs, 'm1'),
    ],
    [
      'requestContributorCredentialOffer',
      requestContributorCredentialOffer.rejected(null, 'r', undefined, 'm1'),
    ],
    ['unlinkGithub', unlinkGithub.rejected(null, 'r', undefined, 'm1')],
  ])('a failed %s keeps its message as the error', (_, action) => {
    const state = contributorReducer({ ...initial(), isLoading: true }, action);

    expect(state.isLoading).toBe(false);
    expect(state.error).toBe('m1');
  });

  test.each([
    ['startGithubLink', startGithubLink.pending('r')],
    [
      'getContributorOnboardingStatus',
      getContributorOnboardingStatus.pending('r'),
    ],
    [
      'requestContributorGpgChallenge',
      requestContributorGpgChallenge.pending('r'),
    ],
    [
      'verifyContributorGpgChallenge',
      verifyContributorGpgChallenge.pending('r', verifyArgs),
    ],
    [
      'requestContributorCredentialOffer',
      requestContributorCredentialOffer.pending('r'),
    ],
    ['unlinkGithub', unlinkGithub.pending('r')],
  ])('starting %s clears the previous error', (_, action) => {
    const state = contributorReducer({ ...initial(), error: 'old' }, action);

    expect(state.error).toBeNull();
  });

  test.each([
    [
      'requestContributorCredentialOffer',
      requestContributorCredentialOffer.fulfilled(
        {
          credentialOffer: 'openid-credential-offer://?x',
          txCode: '12345678',
          expiresAt: '2026-01-01T00:10:00.000Z',
          issuanceSessionId: 'session-1',
        },
        'r',
      ),
    ],
    ['unlinkGithub', unlinkGithub.fulfilled(undefined, 'r')],
  ])('a finished %s stops loading', (_, action) => {
    const state = contributorReducer({ ...initial(), isLoading: true }, action);

    expect(state.isLoading).toBe(false);
  });

  test('clearError and setCurrentStep', () => {
    let state = contributorReducer(
      { ...initial(), currentStep: OnboardingStep.Sign, error: 'old' },
      contributorActions.clearError(),
    );
    expect(state.error).toBeNull();

    state = contributorReducer(
      state,
      contributorActions.setCurrentStep(OnboardingStep.RequestChallenge),
    );
    expect(state.currentStep).toBe(OnboardingStep.RequestChallenge);
  });

  test('a completed step clears the error of an earlier failure', () => {
    const state = contributorReducer(
      {
        ...initial(),
        currentStep: OnboardingStep.ReceiveCredential,
        error: 'Failed to fetch onboarding status',
      },
      contributorActions.markStepCompleted(OnboardingStep.ReceiveCredential),
    );

    expect(state.error).toBeNull();
  });

  test('resetOnboarding starts over', () => {
    const state = contributorReducer(
      {
        ...initial(),
        currentStep: OnboardingStep.ReceiveCredential,
        completedSteps: [
          OnboardingStep.LinkGithub,
          OnboardingStep.RequestChallenge,
          OnboardingStep.Sign,
          OnboardingStep.ReceiveCredential,
        ],
        githubLinked: true,
        githubUsername: 'octocat',
        githubAccountId: '583231',
        activeChallenge: challenge,
        binding,
        error: 'old',
      },
      contributorActions.resetOnboarding(),
    );

    expect(state).toEqual(initial());
  });

  test('markStepCompleted adds a step once', () => {
    let state = contributorReducer(
      {
        ...initial(),
        currentStep: OnboardingStep.ReceiveCredential,
        completedSteps: [
          OnboardingStep.LinkGithub,
          OnboardingStep.RequestChallenge,
          OnboardingStep.Sign,
        ],
      },
      contributorActions.markStepCompleted(OnboardingStep.ReceiveCredential),
    );
    state = contributorReducer(
      state,
      contributorActions.markStepCompleted(OnboardingStep.ReceiveCredential),
    );

    expect(state.completedSteps).toEqual([
      OnboardingStep.LinkGithub,
      OnboardingStep.RequestChallenge,
      OnboardingStep.Sign,
      OnboardingStep.ReceiveCredential,
    ]);
  });
});

describe('contributor selectors', () => {
  test('read the contributor state', () => {
    const state = createTestStore({
      contributor: {
        ...initial(),
        currentStep: OnboardingStep.Sign,
        completedSteps: [
          OnboardingStep.LinkGithub,
          OnboardingStep.RequestChallenge,
        ],
        githubLinked: true,
        githubUsername: 'octocat',
        activeChallenge: challenge,
        binding,
        isLoading: true,
        error: 'oops',
      },
    }).getState();

    expect(getContributorStep(state)).toBe(OnboardingStep.Sign);
    expect(getContributorCompletedSteps(state)).toEqual([
      OnboardingStep.LinkGithub,
      OnboardingStep.RequestChallenge,
    ]);
    expect(getContributorGithubLinked(state)).toBe(true);
    expect(getContributorGithubUsername(state)).toBe('octocat');
    expect(getContributorActiveChallenge(state)).toEqual(challenge);
    expect(getContributorBinding(state)).toEqual(binding);
    expect(getContributorIsLoading(state)).toBe(true);
    expect(getContributorError(state)).toBe('oops');
  });
});
