import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';

import ROUTES from '@/app/routes/RoutePaths';
import {
  contributorActions,
  getContributorActiveChallenge,
  getContributorBinding,
  getContributorCompletedSteps,
  getContributorError,
  getContributorGithubUsername,
  getContributorIsLoading,
  getContributorOnboardingStatus,
  getContributorStep,
  OnboardingStep,
} from '@/entities/Contributor';
import { OnboardingStepper } from '@/pages/Contributor/components/OnboardingStepper';
import { useAppDispatch } from '@/shared/lib/hooks/useAppDispatch';
import { Button } from '@/shared/ui/Button';

import ChallengeStep from './steps/ChallengeStep';
import GithubLoginStep from './steps/GithubLoginStep';
import SignStep from './steps/SignStep';
import VerifyStep from './steps/VerifyStep';

import * as cls from './ContributorOnboarding.module.scss';

const ContributorOnboarding: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();

  const currentStep = useSelector(getContributorStep);
  const completedSteps = useSelector(getContributorCompletedSteps);
  const activeChallenge = useSelector(getContributorActiveChallenge);
  const binding = useSelector(getContributorBinding);
  const isLoading = useSelector(getContributorIsLoading);
  const error = useSelector(getContributorError);
  const githubUsername = useSelector(getContributorGithubUsername);
  const [isStatusFailed, setIsStatusFailed] = useState(false);

  const loadStatus = useCallback(async () => {
    const result = await dispatch(getContributorOnboardingStatus());
    setIsStatusFailed(getContributorOnboardingStatus.rejected.match(result));
  }, [dispatch]);

  // The status fast-forwards the wizard past the steps the user has completed. No session check:
  // on a full load the provider registers the session after this effect, and the API client
  // reads the token only when the request goes out
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleChallengeReady = useCallback(() => {
    dispatch(contributorActions.setCurrentStep(OnboardingStep.Sign));
  }, [dispatch]);

  const handleVerified = useCallback(() => {
    dispatch(
      contributorActions.setCurrentStep(OnboardingStep.ReceiveCredential),
    );
    // The verify response has no binding; the status returns the verified one
    void loadStatus();
  }, [dispatch, loadStatus]);

  const handleCredentialStored = useCallback(() => {
    dispatch(
      contributorActions.markStepCompleted(OnboardingStep.ReceiveCredential),
    );
  }, [dispatch]);

  // The stepper marks the current step as failed until the user acts again: the thunks clear the
  // error when they start, and going back to request a new challenge clears it here
  const handleNeedNewChallenge = useCallback(() => {
    dispatch(contributorActions.clearError());
    dispatch(
      contributorActions.setCurrentStep(OnboardingStep.RequestChallenge),
    );
  }, [dispatch]);

  const handleUnlinked = useCallback(() => {
    dispatch(contributorActions.resetOnboarding());
    void loadStatus();
  }, [dispatch, loadStatus]);

  useEffect(() => {
    if (currentStep === OnboardingStep.Sign && !activeChallenge) {
      dispatch(
        contributorActions.setCurrentStep(OnboardingStep.RequestChallenge),
      );
    }
  }, [activeChallenge, currentStep, dispatch]);

  const renderStep = () => {
    switch (currentStep) {
      case OnboardingStep.LinkGithub:
        return <GithubLoginStep />;

      case OnboardingStep.RequestChallenge:
        return (
          <ChallengeStep
            githubUsername={githubUsername}
            onChallengeReady={handleChallengeReady}
          />
        );

      case OnboardingStep.Sign:
        if (!activeChallenge) return null;
        return (
          <SignStep
            challenge={activeChallenge}
            onVerified={handleVerified}
            onNeedNewChallenge={handleNeedNewChallenge}
          />
        );

      case OnboardingStep.ReceiveCredential:
        return (
          <VerifyStep
            binding={binding}
            onCredentialStored={handleCredentialStored}
            onUnlinked={handleUnlinked}
          />
        );

      default:
        return null;
    }
  };

  return (
    <div className={cls.container}>
      <div className={cls.header}>
        <button
          className={cls.backBtn}
          onClick={() => navigate(ROUTES.CONTRIBUTOR)}
          aria-label="Back to contributor hub"
        >
          <span className={cls.backIcon}>←</span>
          Back
        </button>
        <div>
          <h1 className={cls.title}>Contributor Onboarding</h1>
          <p className={cls.subtitle}>
            Verify your identity and receive your Hiero contributor credential
          </p>
        </div>
      </div>

      <OnboardingStepper
        currentStep={currentStep}
        completedSteps={completedSteps}
        errorStep={error ? currentStep : undefined}
      />

      {isStatusFailed && (
        <div
          className={cls.statusError}
          role="alert"
        >
          <p>{t('Contributor.messages.statusFailed')}</p>
          <Button
            buttonType="outlined"
            isSmall
            onPress={() => void loadStatus()}
          >
            {t('Contributor.buttons.retry')}
          </Button>
        </div>
      )}

      {isLoading && (
        <div className={cls.loadingBar}>
          <div className={cls.loadingBarFill} />
        </div>
      )}

      <div
        key={currentStep}
        className={cls.stepWrapper}
      >
        {renderStep()}
      </div>
    </div>
  );
};

export default ContributorOnboarding;
