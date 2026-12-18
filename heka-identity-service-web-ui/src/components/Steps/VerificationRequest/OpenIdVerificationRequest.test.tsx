import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import toast from 'react-hot-toast';

import { pollTimeout } from '@/const/behaviour';
import {
  OpenIdPresentationState,
  PresentationFailureReason,
  PresentationSchema,
} from '@/entities/Presentation/model/types/presentation';
import {
  Openid4CredentialFormat,
  ProtocolType,
} from '@/entities/Schema/model/types/schema';
import { USER_ID } from '@/entities/User/model/const';
import { X509Signer } from '@/entities/X509Signer';
import { makeSchema } from '@/pages/VerifyCredential/testUtils';
import { PresentationRequestStep } from '@/pages/VerifyCredential/VerifyCredential.config';
import { isDcApiSupported } from '@/shared/lib/dcApi';
import {
  createMockApi,
  MockApi,
  renderWithProviders,
} from '@/shared/lib/tests/renderWithProviders';
import {
  mockWebWalletExtension,
  postFromExtension,
} from '@/shared/lib/webWallet/testUtils';

import { PresentationRequestContext } from './VerificationRequest';
import { VerificationRequest } from './VerificationRequest';

jest.mock('@/components/QRCode', () => ({
  QRCode: jest.requireActual('./testUtils').QRCodeStub,
}));
jest.mock('@/shared/lib/dcApi', () => ({
  ...jest.requireActual('@/shared/lib/dcApi'),
  isDcApiSupported: jest.fn(() => false),
}));

const mockIsDcApiSupported = isDcApiSupported as jest.Mock;

const schema = makeSchema();

const context: PresentationRequestContext = {
  protocolType: ProtocolType.Oid4vc,
  credentialType: Openid4CredentialFormat.SdJwt,
  schema,
  attributes: ['firstName'],
};

// The thunk checks `constructor.name`, so the class must be called DigitalCredential
class DigitalCredential {
  constructor(public data: unknown) {}
}

const domError = (name: string) => {
  const error = new Error(name);
  error.name = name;
  return error;
};

const mockCredentialsGet = (impl: (options: unknown) => Promise<unknown>) => {
  const get = jest.fn(impl);
  Object.defineProperty(global.navigator, 'credentials', {
    value: { get },
    configurable: true,
    writable: true,
  });
  return get;
};

const stubVerifier = (api: MockApi, signers: Array<X509Signer> = []) => {
  api.post.mockImplementation((url: string) => {
    if (url === '/openid4vc/verification-session/request') {
      return Promise.resolve({
        data: {
          authorizationRequest: 'openid4vp://request',
          authorizationRequestObject: { nonce: 'n-1' },
          verificationSession: {
            id: 'vs-1',
            state: OpenIdPresentationState.RequestCreated,
          },
        },
      });
    }
    if (url === '/openid4vc/verification-session/vs-1/verify') {
      return Promise.resolve({
        data: { sharedAttributes: { firstName: 'Alice', adult: true } },
      });
    }
    return Promise.resolve({ data: undefined });
  });
  // The Digital Credentials API step lists the verifier's X.509 signers; none are provisioned by default
  api.get.mockImplementation((url: string) =>
    Promise.resolve({ data: url === '/x509/signers' ? signers : undefined }),
  );
};

const renderRequest = (
  ctx: PresentationRequestContext = context,
  options: {
    api?: MockApi;
    initialState?: { presentations: PresentationSchema };
  } = {},
) => {
  const onChangeStep = jest.fn();
  const view = renderWithProviders(
    <VerificationRequest
      context={ctx}
      stepDetails={PresentationRequestStep}
      onChangeStep={onChangeStep}
    />,
    options,
  );
  return { ...view, onChangeStep };
};

describe('OpenIdVerificationRequest', () => {
  beforeEach(() => {
    localStorage.setItem(USER_ID, 'did:key:verifier');
    mockIsDcApiSupported.mockReturnValue(false);
  });

  afterEach(() => {
    localStorage.clear();
  });

  describe('QR code', () => {
    test('requests a presentation and shows the authorization request as a QR code', async () => {
      const api = createMockApi();
      stubVerifier(api);
      renderRequest(context, { api });

      expect(await screen.findByTestId('qr')).toHaveTextContent(
        'openid4vp://request',
      );
      expect(api.post).toHaveBeenCalledWith(
        '/openid4vc/verification-session/request',
        expect.anything(),
      );
      expect(
        screen.queryByText('How would you like to present?'),
      ).not.toBeInTheDocument();
    });

    test('reports an incomplete context instead of requesting', async () => {
      const error = jest.spyOn(toast, 'error');
      const { api } = renderRequest({ ...context, schema: undefined });

      await waitFor(() =>
        expect(error).toHaveBeenCalledWith(
          'Credential verification context is invalid',
        ),
      );
      expect(api.post).not.toHaveBeenCalled();
    });

    test('polls the session until the response is verified', async () => {
      const api = createMockApi();
      stubVerifier(api);
      api.get.mockResolvedValue({
        data: {
          id: 'vs-1',
          state: OpenIdPresentationState.ResponseVerified,
          sharedAttributes: { firstName: 'Alice' },
        },
      });
      renderRequest(context, { api });

      expect(
        await screen.findByText('Credential verified', {}, { timeout: 4000 }),
      ).toBeInTheDocument();
      expect(api.get).toHaveBeenCalledWith(
        '/openid4vc/verification-session/vs-1',
      );
      expect(screen.getByText('Alice')).toBeInTheDocument();
    });
  });

  describe('Heka Web Wallet', () => {
    const openWallet = () =>
      screen.findByRole('button', { name: 'Open in Heka Web Wallet' });

    afterEach(() => jest.restoreAllMocks());

    test('hands the request to the detected wallet and shows its error', async () => {
      const user = userEvent.setup();
      const error = jest.spyOn(toast, 'error');
      const { sent } = mockWebWalletExtension();
      const api = createMockApi();
      stubVerifier(api);
      renderRequest(context, { api });

      await user.click(await openWallet());

      expect(sent).toEqual([
        {
          source: 'heka-web-wallet-bridge',
          type: 'PRESENT_REQUEST',
          payload: { requestUri: 'openid4vp://request' },
        },
      ]);

      act(() => {
        postFromExtension('PRESENT_STATUS', {
          requestUri: 'openid4vp://request',
          state: 'error',
          message: 'No matching credential',
        });
      });
      expect(error).toHaveBeenCalledWith('No matching credential');
    });

    test('is not offered without the extension', async () => {
      const postMessage = jest.spyOn(window, 'postMessage');
      const api = createMockApi();
      stubVerifier(api);
      renderRequest(context, { api });
      await screen.findByTestId('qr');

      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

      expect(postMessage).toHaveBeenCalledWith(
        { source: 'heka-web-wallet-bridge', type: 'PING' },
        window.location.origin,
      );
      expect(
        screen.queryByRole('button', { name: 'Open in Heka Web Wallet' }),
      ).not.toBeInTheDocument();
    });
  });

  describe('verification failed', () => {
    const revokedMessage =
      '\t- [0]: Error occured during verification of presentation. Status is not valid - SDJWTException: Status is not valid';

    test('stops polling a session that ends in Error and says the credential was revoked', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      api.get.mockResolvedValue({
        data: {
          id: 'vs-1',
          state: OpenIdPresentationState.Error,
          errorMessage: revokedMessage,
        },
      });
      const { onChangeStep } = renderRequest(context, { api });

      expect(
        await screen.findByText('Verification failed', {}, { timeout: 4000 }),
      ).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The credential has been revoked.',
      );
      expect(screen.queryByTestId('qr')).not.toBeInTheDocument();
      expect(
        screen.queryByText('Credential verification request'),
      ).not.toBeInTheDocument();
      // Credo's message stays out of the page
      expect(document.body).not.toHaveTextContent(/SDJWT|Status is not valid/);
      expect(
        screen.queryByRole('button', { name: 'Save as template' }),
      ).not.toBeInTheDocument();

      const polls = api.get.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, pollTimeout + 500));
      expect(api.get).toHaveBeenCalledTimes(polls);

      await user.click(
        screen.getByRole('button', { name: 'Verify more credential' }),
      );
      expect(onChangeStep).toHaveBeenCalledWith('SelectProtocolType');
    }, 10000);

    test.each([
      [PresentationFailureReason.Revoked, 'The credential has been revoked.'],
      [
        PresentationFailureReason.Expired,
        'The verification request expired before the wallet responded.',
      ],
      [
        PresentationFailureReason.Unknown,
        'The credential could not be verified, or the holder declined the request.',
      ],
      [
        undefined,
        'The credential could not be verified, or the holder declined the request.',
      ],
    ])('explains a %s failure', (failureReason, text) => {
      renderRequest(context, {
        initialState: {
          presentations: {
            isLoading: false,
            presentationSession: {
              id: 'vs-1',
              state: OpenIdPresentationState.Error,
              failureReason,
            },
          },
        },
      });

      expect(screen.getByText('Verification failed')).toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(text);
    });
  });

  describe('Digital Credentials API', () => {
    beforeEach(() => {
      mockIsDcApiSupported.mockReturnValue(true);
    });

    test('lets the user fall back to the QR code', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      renderRequest(context, { api });

      expect(
        screen.getByText('How would you like to present?'),
      ).toBeInTheDocument();
      expect(api.post).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Legacy QR code' }));

      expect(await screen.findByTestId('qr')).toBeInTheDocument();
    });

    test('presents through the browser wallet and shows the verified attributes', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      const get = mockCredentialsGet(() =>
        Promise.resolve(new DigitalCredential({ vp_token: 'token' })),
      );
      renderRequest(context, { api });

      await user.click(
        screen.getByRole('button', { name: 'Digital Credentials API' }),
      );
      expect(
        screen.getByText('Present with a digital wallet'),
      ).toBeInTheDocument();
      await user.click(
        screen.getByRole('button', { name: 'Present credential' }),
      );

      expect(
        await screen.findByText('Credential verified'),
      ).toBeInTheDocument();
      expect(get).toHaveBeenCalled();
      expect(api.post).toHaveBeenCalledWith(
        '/openid4vc/verification-session/vs-1/verify',
        expect.objectContaining({
          authorizationResponse: { vp_token: 'token' },
        }),
      );
      expect(screen.getByText('Alice')).toBeInTheDocument();
      expect(screen.getByText('Yes')).toBeInTheDocument();
    });

    test('offers the X.509 signers by fingerprint and signs the request with the chosen one', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      const signer: X509Signer = {
        id: 'signer-1',
        clientIdPrefix: 'x509_hash',
        fingerprint: 'abcdef0123456789',
        isDefault: true,
        expiresInDays: 200,
        expired: false,
      };
      stubVerifier(api, [signer]);
      mockCredentialsGet(() =>
        Promise.resolve(new DigitalCredential({ vp_token: 'token' })),
      );
      renderRequest(context, { api });

      await user.click(
        screen.getByRole('button', { name: 'Digital Credentials API' }),
      );
      await user.click(
        await screen.findByRole('button', { name: /Verifier default/ }),
      );
      await user.click(
        screen.getByRole('option', {
          name: 'X.509 · x509_hash · abcdef012345… (default)',
        }),
      );
      await user.click(
        screen.getByRole('button', { name: 'Present credential' }),
      );

      expect(
        await screen.findByText('Credential verified'),
      ).toBeInTheDocument();
      expect(api.post).toHaveBeenCalledWith(
        '/openid4vc/verification-session/request',
        expect.objectContaining({
          requestSigner: {
            method: 'x5c',
            clientIdPrefix: 'x509_hash',
            certificateId: 'signer-1',
          },
        }),
      );
    });

    test.each([
      ['NotAllowedError', 'Presentation cancelled. No credential was shared.'],
      [
        'NotSupportedError',
        'This browser cannot present credentials with the Digital Credentials API. Try the QR code option instead.',
      ],
      [
        'TypeError',
        'Could not get a credential via the Digital Credentials API. Make sure a compatible wallet is installed, then try again.',
      ],
    ])('explains a %s from the wallet picker', async (name, message) => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      mockCredentialsGet(() => Promise.reject(domError(name)));
      renderRequest(context, { api });

      await user.click(
        screen.getByRole('button', { name: 'Digital Credentials API' }),
      );
      await user.click(
        screen.getByRole('button', { name: 'Present credential' }),
      );

      expect(await screen.findByText(message)).toBeInTheDocument();
    });

    test('cancels a pending wallet request', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      mockCredentialsGet(
        (options) =>
          new Promise((_, reject) => {
            const { signal } = options as { signal: AbortSignal };
            signal.addEventListener('abort', () =>
              reject(domError('AbortError')),
            );
          }),
      );
      renderRequest(context, { api });

      await user.click(
        screen.getByRole('button', { name: 'Digital Credentials API' }),
      );
      await user.click(
        screen.getByRole('button', { name: 'Present credential' }),
      );
      await user.click(await screen.findByRole('button', { name: 'Cancel' }));

      expect(
        await screen.findByText(
          'Presentation cancelled. No credential was shared.',
        ),
      ).toBeInTheDocument();
    });

    test('leaving the step aborts a pending wallet request', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      let pickerSignal: AbortSignal | undefined;
      mockCredentialsGet((options) => {
        pickerSignal = (options as { signal: AbortSignal }).signal;
        return new Promise(() => {});
      });
      const { unmount } = renderRequest(context, { api });

      await user.click(
        screen.getByRole('button', { name: 'Digital Credentials API' }),
      );
      await user.click(
        screen.getByRole('button', { name: 'Present credential' }),
      );
      await waitFor(() => expect(pickerSignal).toBeDefined());

      unmount();

      expect(pickerSignal?.aborted).toBe(true);
      expect(api.post).not.toHaveBeenCalledWith(
        '/openid4vc/verification-session/vs-1/verify',
        expect.anything(),
      );
    });

    test('rejects an incomplete context and can go back to the method choice', async () => {
      const user = userEvent.setup();
      const api = createMockApi();
      stubVerifier(api);
      renderRequest({ ...context, credentialType: undefined }, { api });

      await user.click(
        screen.getByRole('button', { name: 'Digital Credentials API' }),
      );
      await user.click(
        screen.getByRole('button', { name: 'Present credential' }),
      );

      expect(
        screen.getByText('Credential verification context is invalid'),
      ).toBeInTheDocument();
      expect(api.post).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Back' }));
      expect(
        screen.getByText('How would you like to present?'),
      ).toBeInTheDocument();
    });
  });

  describe('presentation received', () => {
    const completedState = (
      sharedAttributes: Array<{ name: string; value: string }>,
    ) => ({
      presentations: {
        isLoading: false,
        presentationSession: {
          id: 'vs-1',
          state: OpenIdPresentationState.ResponseVerified,
          sharedAttributes,
        },
      },
    });

    test('lists the shared attributes in schema order with readable booleans', () => {
      renderRequest(context, {
        initialState: completedState([
          { name: 'age', value: 'false' },
          { name: 'lastName', value: 'Smith' },
          { name: 'firstName', value: 'true' },
        ]),
      });

      const rows = screen
        .getAllByText(/^(firstName|lastName|age)$/)
        .map((el) => [el.textContent, el.nextSibling?.textContent]);
      expect(rows).toEqual([
        ['firstName', 'Yes'],
        ['lastName', 'Smith'],
        ['age', 'No'],
      ]);
    });

    test('moves on and offers to save the request as a template', async () => {
      const user = userEvent.setup();
      const { onChangeStep } = renderRequest(context, {
        initialState: completedState([]),
      });

      await user.click(
        screen.getByRole('button', { name: 'Verify more credential' }),
      );
      expect(onChangeStep).toHaveBeenCalledWith('SelectProtocolType');

      await user.click(
        screen.getByRole('button', { name: 'Save as template' }),
      );
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    test('hides template saving in the demo', () => {
      renderRequest(
        { ...context, useDemo: true },
        { initialState: completedState([]) },
      );

      expect(
        screen.queryByRole('button', { name: 'Save as template' }),
      ).not.toBeInTheDocument();
    });
  });
});
