import React, { useCallback, useState } from 'react';

import { startGithubLink } from '@/entities/Contributor';
import GithubIcon from '@/shared/assets/icons/github.svg';
import { useAppDispatch } from '@/shared/lib/hooks/useAppDispatch';

import * as cls from './Step.module.scss';

interface Props {
  onSkip?: () => void;
}

const GithubLoginStep: React.FC<Props> = () => {
  const dispatch = useAppDispatch();
  const [isLinking, setIsLinking] = useState(false);

  const handleGithubLink = useCallback(async () => {
    if (isLinking) return;
    setIsLinking(true);
    try {
      const result = await dispatch(startGithubLink()).unwrap();
      window.location.href = result.authorizationUrl;
    } catch (err) {
      console.error('Failed to start GitHub account linking:', err);
      setIsLinking(false);
    }
  }, [dispatch, isLinking]);

  return (
    <div className={cls.step}>
      <div className={cls.stepIcon}>
        <GithubIcon
          width={48}
          height={48}
          aria-hidden
        />
      </div>

      <h2 className={cls.stepHeading}>Link your GitHub account</h2>
      <p className={cls.stepDescription}>
        You stay signed in with Heka. Linking GitHub reads your account id so
        the contributor credential can be issued to this wallet.
      </p>

      <ul className={cls.infoList}>
        <li>
          <span className={cls.infoIcon}>🔒</span>
          <span>
            Heka only reads your public profile and account ID — no write access
          </span>
        </li>
        <li>
          <span className={cls.infoIcon}>🪪</span>
          <span>
            Your GitHub Account ID is used as the primary identity claim in your
            credential
          </span>
        </li>
        <li>
          <span className={cls.infoIcon}>🔑</span>
          <span>
            You will be redirected back here automatically after authorisation
          </span>
        </li>
      </ul>

      <button
        id="github-link-btn"
        className={cls.primaryBtn}
        onClick={() => void handleGithubLink()}
        disabled={isLinking}
      >
        <GithubIcon
          width={20}
          height={20}
          aria-hidden
        />
        {isLinking ? 'Opening GitHub…' : 'Link GitHub Account'}
      </button>

      <p className={cls.privacyNote}>
        By continuing, you agree to Hiero&apos;s{' '}
        <a
          href="https://hiero.org/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className={cls.link}
        >
          privacy policy
        </a>
        . Your private key never leaves your device.
      </p>
    </div>
  );
};

export default GithubLoginStep;
