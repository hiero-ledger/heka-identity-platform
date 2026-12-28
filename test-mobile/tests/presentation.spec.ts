import {
  CredentialType,
  IdentityService,
  OfferedCredential,
  PLAYWRIGHT_SD_JWT,
  PresentationRequest,
  SECOND_SD_JWT,
  sdJwtQuery,
  VerificationSession,
} from '../api/identity-service';
import { text, WalletApp } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * Presentation requests (OpenID4VP): sharing with a verifier, selective disclosure, a choice between
 * matching credentials, claim value filters, credential_sets, Presentation Exchange, an encrypted
 * response, declines, requests the wallet cannot answer, several credentials in one request and
 * revoked credentials. Needs the local backend. The Proof Request screen has no test IDs, so its
 * elements are found by their English texts and accessibility labels.
 *
 * One wallet for the file: beforeAll issues it two credentials of the same type, Ada and Grace. A
 * test that needs one of them picks it with a claim value filter. The second type and the revoked
 * credential are added only by the last tests, because the tests before rely on their absence.
 */

const ADA = { first_name: 'Ada', last_name: 'Lovelace' };
const GRACE = { first_name: 'Grace', last_name: 'Hopper' };
const REVOKED = { first_name: 'Revoked', last_name: 'Credential' };
const REQUEST_ERROR = 'Unable to accept proof request.';
const REVOKED_TITLE = 'This credential has been revoked by its issuer';
// A credential type no test issues, for a request the wallet cannot satisfy.
const NOT_IN_WALLET: CredentialType = {
  id: 'PlaywrightNotInWallet',
  format: 'vc+sd-jwt',
  vct: 'https://example.com/not-in-wallet',
};

const selective = (type: CredentialType, claims: Record<string, string>): OfferedCredential => ({
  type,
  claims,
  selective: true,
});

/** Accepts an offer of the credential; returns its issuance session id. */
async function issue(
  walletApp: WalletApp,
  identityService: IdentityService,
  credential: OfferedCredential,
): Promise<string> {
  const offer = await identityService.createOffer([credential]);
  await walletApp.openLink(offer.link);
  await walletApp.acceptCredentialOffer();
  await walletApp.waitForHome();

  return offer.sessionId;
}

/** Shares the open request and returns the verifier's verified session. */
async function shareAndVerify(
  walletApp: WalletApp,
  identityService: IdentityService,
  request: PresentationRequest,
): Promise<VerificationSession> {
  return test.step('share: the verifier verifies the presentation', async () => {
    await walletApp.sharePresentation();
    const session = await identityService.waitForVerificationResult(request.sessionId);
    expect(session.state, session.errorMessage).toBe('ResponseVerified');

    return session;
  });
}

const presentedTypes = (session: VerificationSession): (string | undefined)[] =>
  (session.presentedCredentials ?? []).map(credential => credential.vct);

test.describe('presentation', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, identityService, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
      await issue(walletApp, identityService, selective(PLAYWRIGHT_SD_JWT, ADA));
      await issue(walletApp, identityService, selective(PLAYWRIGHT_SD_JWT, GRACE));
    });
  });

  test('an SD-JWT credential is presented to a verifier', async ({ walletApp, identityService }) => {
    const request = await test.step('a request for both claims of Ada', async () => {
      const created = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: [ADA.first_name] },
        'last_name',
      ]);
      await walletApp.openLink(created.link);

      return created;
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    await test.step('the verifier got the claims and the credential', async () => {
      expect(session.sharedAttributes).toMatchObject(ADA);
      expect(session.presentedCredentials).toEqual([
        expect.objectContaining({ format: 'dc+sd-jwt', vct: PLAYWRIGHT_SD_JWT.vct }),
      ]);
    });
  });

  test('only the requested claim is shown and shared (selective disclosure)', async ({
    walletApp,
    identityService,
  }) => {
    const request = await test.step("open a request for Ada's first_name only", async () => {
      const created = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: [ADA.first_name] },
      ]);
      await walletApp.openLink(created.link);
      await walletApp.waitForPresentationRequest();

      return created;
    });

    await test.step('the screen names the verifier and lists only first name', async () => {
      // The verifier is named by the host of its response_uri.
      expect(await walletApp.isShownWithin(text('Verifier'), 30_000)).toBe(true);
      expect(await walletApp.isShown(text('localhost'))).toBe(true);
      expect(await walletApp.isShownWithin(text(ADA.first_name), 30_000)).toBe(true);
      expect(await walletApp.isShown(text('last name')), 'last name on the screen').toBe(false);
      expect(await walletApp.isShown(text(ADA.last_name))).toBe(false);
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    await test.step('the verifier got first_name and not last_name', async () => {
      expect(session.sharedAttributes?.first_name).toBe(ADA.first_name);
      expect(session.sharedAttributes).not.toHaveProperty('last_name');
    });
  });

  test('with two matching credentials, the chosen one is shared', async ({
    walletApp,
    identityService,
  }) => {
    const request = await test.step('open a request both credentials match', async () => {
      const created = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        'first_name',
      ]);
      await walletApp.openLink(created.link);
      await walletApp.waitForPresentationRequest();

      return created;
    });

    await test.step('Change credential, choose Grace', async () => {
      await walletApp.changeCredential(GRACE.first_name);
      expect(await walletApp.isShownWithin(text(GRACE.first_name), 15_000)).toBe(true);
      expect(await walletApp.isShown(text(ADA.first_name))).toBe(false);
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    expect(session.sharedAttributes?.first_name).toBe(GRACE.first_name);
  });

  test('a claim value filter picks the matching credential; no match means no Share', async ({
    walletApp,
    identityService,
  }) => {
    await test.step('first_name must be Grace: the wallet offers Grace, not Ada', async () => {
      const request = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: [GRACE.first_name] },
      ]);
      await walletApp.openLink(request.link);
      expect(await walletApp.isShownWithin(text(GRACE.first_name), 30_000)).toBe(true);
      expect(await walletApp.isShown(text(ADA.first_name))).toBe(false);
      const session = await shareAndVerify(walletApp, identityService, request);
      expect(session.sharedAttributes?.first_name).toBe(GRACE.first_name);
    });

    await test.step('first_name must be Nobody: nothing matches, no Share', async () => {
      const request = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: ['Nobody'] },
      ]);
      await walletApp.openLink(request.link);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.isShareShown()).toBe(false);
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
    });
  });

  test('credential_sets: the wallet shares the option it can satisfy', async ({
    walletApp,
    identityService,
  }) => {
    // The wallet holds only the first type so far; the request prefers the second and accepts the first.
    const request = await test.step('open a request: the second type, or else the first', async () => {
      const created = await identityService.createPresentationRequest({
        dcql: {
          credentials: [
            sdJwtQuery('first', PLAYWRIGHT_SD_JWT, [{ name: 'first_name', values: [ADA.first_name] }]),
            sdJwtQuery('second', SECOND_SD_JWT, ['first_name']),
          ],
          credential_sets: [{ options: [['second'], ['first']], required: true }],
        },
      });
      await walletApp.openLink(created.link);

      return created;
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    expect(presentedTypes(session)).toEqual([PLAYWRIGHT_SD_JWT.vct]);
    expect(session.sharedAttributes?.first_name).toBe(ADA.first_name);
  });

  test('a Presentation Exchange request is answered', async ({ walletApp, identityService }) => {
    const request = await test.step('open a Presentation Exchange request (OpenID4VP draft 21)', async () => {
      const created = await identityService.createPresentationRequest({
        presentationExchange: {
          id: 'playwright-e2e-pex',
          input_descriptors: [
            {
              id: 'playwright-e2e-credential',
              format: {
                'vc+sd-jwt': {
                  'sd-jwt_alg_values': ['EdDSA', 'ES256'],
                  'kb-jwt_alg_values': ['EdDSA', 'ES256'],
                },
              },
              constraints: {
                limit_disclosure: 'required',
                fields: [
                  { path: ['$.vct'], filter: { type: 'string', const: PLAYWRIGHT_SD_JWT.vct } },
                  { path: ['$.first_name'] },
                ],
              },
            },
          ],
        },
      });
      await walletApp.openLink(created.link);

      return created;
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    expect(presentedTypes(session)).toEqual([PLAYWRIGHT_SD_JWT.vct]);
    expect([ADA.first_name, GRACE.first_name]).toContain(session.sharedAttributes?.first_name);
    expect(session.sharedAttributes).not.toHaveProperty('last_name');
  });

  test('an encrypted response (direct_post.jwt) is verified', async ({ walletApp, identityService }) => {
    const request = await test.step('open a request answered by direct_post.jwt', async () => {
      const created = await identityService.createPresentationRequest({
        responseMode: 'direct_post.jwt',
        dcql: {
          credentials: [
            sdJwtQuery('first', PLAYWRIGHT_SD_JWT, [{ name: 'first_name', values: [ADA.first_name] }]),
          ],
        },
      });
      await walletApp.openLink(created.link);

      return created;
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    expect(session.sharedAttributes?.first_name).toBe(ADA.first_name);
  });

  test('a declined request sends nothing to the verifier', async ({ walletApp, identityService }) => {
    const request = await test.step('open a presentation request and decline it', async () => {
      const created = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        'first_name',
      ]);
      await walletApp.openLink(created.link);
      await walletApp.waitForPresentationRequest();
      await walletApp.declinePresentation();

      return created;
    });

    await test.step('the wallet is back on Home, the credentials kept', async () => {
      await walletApp.waitForHome();
      expect(
        await walletApp.isCredentialShown(PLAYWRIGHT_SD_JWT.vct.replace(/^https?:\/\//, ''), 15_000),
      ).toBe(true);
    });

    await test.step('the verifier received no presentation', async () => {
      // The wallet sends the verifier no refusal: the session stays where the wallet fetched the
      // request, and the verifier only learns of the decline by its own timeout.
      const session = await identityService.verificationSession(request.sessionId);
      expect(session.state).toBe('RequestUriRetrieved');
      expect(session.sharedAttributes).toBeUndefined();
    });
  });

  test('a request the wallet has no credential for cannot be shared', async ({
    walletApp,
    identityService,
  }) => {
    await test.step('open a request for a credential type the wallet does not hold', async () => {
      const request = await identityService.createSdJwtPresentationRequest(NOT_IN_WALLET, ['first_name']);
      await walletApp.openLink(request.link);
      await walletApp.waitForPresentationRequest();
    });

    await test.step('the request lists the missing type and offers only Decline', async () => {
      expect(
        await walletApp.isShown(text(NOT_IN_WALLET.vct.replace(/^https?:\/\//, ''))),
        'the requested type',
      ).toBe(true);
      expect(await walletApp.isShareShown(), 'Share').toBe(false);
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
    });
  });

  test('an answered request and an unknown request show an error', async ({
    walletApp,
    identityService,
  }) => {
    const answered = await test.step('answer a request', async () => {
      const request = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: [ADA.first_name] },
      ]);
      await walletApp.openLink(request.link);
      await shareAndVerify(walletApp, identityService, request);

      return request.link;
    });

    await test.step('open the answered request again', async () => {
      await walletApp.openLink(answered);
      expect(await walletApp.errorDetails(REQUEST_ERROR)).toContain('Error code: 1027');
      await walletApp.tapText('Okay');
      await walletApp.waitForHome();
    });

    await test.step('open a request the verifier never created', async () => {
      const unknown = new URL(answered);
      const requestUri = unknown.searchParams.get('request_uri') ?? '';
      unknown.searchParams.set(
        'request_uri',
        requestUri.replace(/[0-9a-f-]{36}$/, '00000000-0000-0000-0000-000000000000'),
      );
      expect(unknown.searchParams.get('request_uri')).not.toBe(requestUri);
      await walletApp.openLink(unknown.toString());
      expect(await walletApp.errorDetails(REQUEST_ERROR)).toContain('Error code: 1027');
      await walletApp.tapText('Okay');
      await walletApp.waitForHome();
    });
  });

  test('one request for two credentials shares both', async ({ walletApp, identityService }) => {
    await test.step('issue a credential of the second type', async () => {
      await issue(walletApp, identityService, selective(SECOND_SD_JWT, GRACE));
    });

    const request = await test.step('open a request with two credential queries', async () => {
      const created = await identityService.createPresentationRequest({
        dcql: {
          credentials: [
            sdJwtQuery('first', PLAYWRIGHT_SD_JWT, [{ name: 'first_name', values: [ADA.first_name] }]),
            sdJwtQuery('second', SECOND_SD_JWT, ['first_name']),
          ],
        },
      });
      await walletApp.openLink(created.link);

      return created;
    });

    const session = await shareAndVerify(walletApp, identityService, request);
    await test.step('the verifier got one credential per query', async () => {
      expect(session.presentedCredentials?.map(credential => credential.credentialQueryId).sort()).toEqual([
        'first',
        'second',
      ]);
      expect(presentedTypes(session).sort()).toEqual([PLAYWRIGHT_SD_JWT.vct, SECOND_SD_JWT.vct]);
    });
  });

  test('a revoked credential is rejected by the verifier', async ({ walletApp, identityService }) => {
    await test.step('issue a credential, which the issuer then revokes', async () => {
      const issuanceSessionId = await issue(walletApp, identityService, selective(PLAYWRIGHT_SD_JWT, REVOKED));
      await identityService.revokeCredential(issuanceSessionId);
    });

    const request = await test.step('open a request for the revoked credential and share', async () => {
      const created = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: [REVOKED.first_name] },
      ]);
      await walletApp.openLink(created.link);
      // The wallet does not check the status before sharing: it offers the revoked credential.
      await walletApp.tapShare();

      return created;
    });

    await test.step('the verifier rejects the presentation: status not valid', async () => {
      const session = await identityService.waitForVerificationResult(request.sessionId);
      expect(session.state).toBe('Error');
      expect(session.errorMessage).toContain('Status is not valid');
      expect(session.sharedAttributes).toBeUndefined();
    });

    await test.step('the wallet tells the user the credential may be revoked', async () => {
      const details = await walletApp.errorDetails('The verifier could not verify your credential');
      expect(details).toContain('Error code: 1027');
      expect(details).toContain('revoked');
      await walletApp.tapText('Okay');
    });
  });

  test('a revoked credential gets the "revoked by its issuer" message', async ({
    walletApp,
    identityService,
  }) => {
    // Known wallet bug. After the verifier rejects a presentation, the wallet checks the status
    // lists of the presented SD-JWT VCs (findRevokedSdJwtVcIds in
    // heka-wallet/app/src/credentials/openid4vc/sdJwtVcStatus.ts) to show this message. In this
    // setup it never fetches the status list (identity-service logs only the verifier's fetch) and
    // logs no warning, so it shows the generic "The verifier could not verify your credential".
    // Uses the credential the test before revoked.
    test.fail();

    await test.step('present the revoked credential', async () => {
      const request = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
        { name: 'first_name', values: [REVOKED.first_name] },
      ]);
      await walletApp.openLink(request.link);
      await walletApp.tapShare();
      const session = await identityService.waitForVerificationResult(request.sessionId);
      expect(session.state).toBe('Error');
    });

    await test.step(`the wallet says: ${REVOKED_TITLE}`, async () => {
      expect(await walletApp.waitForText(REVOKED_TITLE, 30_000), REVOKED_TITLE).toBe(true);
    });
  });
});
