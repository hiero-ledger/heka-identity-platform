import { render, screen } from '@testing-library/react';

import '@/translations';

import { ErrorBoundary } from './index';

const QRCode = () => {
  throw new RangeError('Data too long');
};

describe('ErrorBoundary', () => {
  test('shows the fallback instead of a blank page when a child throws during render', () => {
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <p>Page</p>
        <QRCode />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Something went wrong!',
    );
    expect(
      screen.getByRole('button', { name: 'Reload page' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Page')).not.toBeInTheDocument();
    expect(consoleError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Data too long' }),
      expect.stringContaining('QRCode'),
    );

    consoleError.mockRestore();
  });

  test('renders its children while they render', () => {
    render(
      <ErrorBoundary>
        <p>Page</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText('Page')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
