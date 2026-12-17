import { Component, ErrorInfo, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui/Button';

import * as cls from './ErrorBoundary.module.scss';

const ErrorFallback = () => {
  const { t } = useTranslation();

  return (
    <div
      className={cls.ErrorFallback}
      role="alert"
    >
      <h2>{t('Common.titles.smthWentWrong')}</h2>
      <Button onPress={() => window.location.reload()}>
        {t('Common.buttons.reload')}
      </Button>
    </div>
  );
};

interface ErrorBoundaryProps {
  children?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/** Shows a fallback with a reload button, instead of a blank page, when rendering throws */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    return this.state.hasError ? <ErrorFallback /> : this.props.children;
  }
}
