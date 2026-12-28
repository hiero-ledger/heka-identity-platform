import { CredentialType, NamedIssuer, sdJwtQuery } from '../api/identity-service';
import { text, WalletApp } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * How the wallet shows unusual texts of a credential: special characters, Unicode and empty values
 * in its name, its issuer, its field names and values, and a list of fields longer than the screen.
 * Each is checked on every screen that shows it: the offer, the confirmation, Home, Credential
 * Details, the proof request and Choose a credential. Needs the local backend.
 *
 * One wallet for the file. The issuance tests add the credentials that the request tests present.
 */

const SPECIAL = `~\`!@#$%^&*()-_+=|\\[]{}:;"'<>,./?`;
const UNICODE = 'тест 测试 ♡€ ☺';
const VCT = 'https://example.com/playwright-e2e-texts';
const FIELD_COUNT = 30;

/** A credential and the texts the wallet must show for it. */
interface TextCase {
  issuer: NamedIssuer;
  type: CredentialType;
  claims: Record<string, string>;
  /** What the wallet shows as its name and as its issuer. */
  title: string;
  issuedBy: string;
  /** Every field name and value it shows; an empty one shows nothing. */
  fields: string[];
}

/** The credentials share a vct, so one request matches all; `kind` picks one of them. */
const textCase = (
  kind: string,
  shown: { name: string; issuer: string },
  claims: Record<string, string>,
): TextCase => ({
  issuer: { publicIssuerId: `playwright-e2e-texts-${kind}`, name: shown.issuer },
  type: {
    id: 'PlaywrightE2ETexts',
    format: 'vc+sd-jwt',
    vct: VCT,
    display: [{ name: shown.name }],
  },
  claims: { kind, ...claims },
  // Without a name of its own the credential is called by its vct, and the issuer by its host.
  title: shown.name || 'Https://example.com/playwright-e2e-texts',
  issuedBy: shown.issuer || 'localhost',
  // The wallet shows the underscores of a field name as spaces.
  fields: Object.entries({ kind, ...claims })
    .flatMap(([name, value]) => [name.replaceAll('_', ' '), value])
    .filter(field => field !== ''),
});

const withTexts = (kind: string, characters: string): TextCase =>
  textCase(
    kind,
    { name: `Name ${characters}`, issuer: `Issuer ${characters}` },
    { [`Field ${characters}`]: `Value ${characters}` },
  );

const CASES: Record<string, TextCase> = {
  'special characters': withTexts('special', SPECIAL),
  'Unicode characters': withTexts('unicode', UNICODE),
  'empty texts': textCase(
    'empty',
    { name: '', issuer: '' },
    { 'empty value': '', '': 'value without a name' },
  ),
};

const FIELD_NAMES = Array.from(
  { length: FIELD_COUNT },
  (_, i) => `field ${String(i + 1).padStart(2, '0')}`,
);
const LONG_LIST = textCase(
  'long',
  { name: 'Long list', issuer: 'Long list issuer' },
  Object.fromEntries(FIELD_NAMES.map(name => [name, `value of ${name}`])),
);

/** Checks the credential's name, issuer and fields on a screen that shows its card and fields. */
async function expectCredential(walletApp: WalletApp, credential: TextCase): Promise<void> {
  for (const shown of [credential.title, `Issued by ${credential.issuedBy}`, ...credential.fields]) {
    expect(await walletApp.isTextOnScreen(shown), `"${shown}" on the screen`).toBe(true);
  }
}

test.describe('credential texts', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, pin }) => {
    await prepareWallet(walletApp, () => walletApp.onboard(pin));
  });

  for (const [name, credential] of Object.entries(CASES)) {
    test(`${name} show in the offer, on Home and in the details`, async ({
      walletApp,
      identityService,
    }) => {
      const offer = await identityService.createOffer([credential], { issuer: credential.issuer });
      await walletApp.openLink(offer.link);

      await test.step('the offer shows the issuer, the name and the fields', async () => {
        expect(await walletApp.isShownWithin(text(credential.issuedBy), 30_000), 'the issuer').toBe(true);
        await expectCredential(walletApp, credential);
      });

      await test.step('the confirmation names the credential and the issuer', async () => {
        await walletApp.tapAcceptOffer();
        const confirmation = `${credential.title}. Issued by ${credential.issuedBy}.`;
        expect(await walletApp.isShownWithin(text(confirmation), 30_000), confirmation).toBe(true);
        await walletApp.closeOfferConfirmation();
        await walletApp.waitForHome();
      });

      await test.step('the card on Home', async () => {
        expect(await walletApp.isShownWithin(text(credential.title)), 'the name').toBe(true);
        expect(await walletApp.isShown(text(credential.issuedBy)), 'the issuer').toBe(true);
      });

      await test.step('Credential Details', async () => {
        await walletApp.tapText(credential.title);
        expect(await walletApp.waitForText('Credential Details')).toBe(true);
        await walletApp.toggleAllClaims('Show');
        await expectCredential(walletApp, credential);
        await walletApp.tapBack();
        await walletApp.waitForHome();
      });
    });
  }

  for (const [name, credential] of Object.entries(CASES)) {
    test(`${name} show in a proof request and reach the verifier`, async ({
      walletApp,
      identityService,
    }) => {
      const request = await identityService.createSdJwtPresentationRequest(credential.type, [
        { name: 'kind', values: [credential.claims.kind] },
      ]);
      await walletApp.openLink(request.link);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.waitForText(credential.title), 'the name').toBe(true);
      await expectCredential(walletApp, credential);

      await walletApp.sharePresentation();
      const session = await identityService.waitForVerificationResult(request.sessionId);
      expect(session.state, session.errorMessage).toBe('ResponseVerified');
      expect(session.sharedAttributes).toMatchObject(credential.claims);
      await walletApp.waitForHome();
    });
  }

  test('Choose a credential shows the texts of every credential', async ({
    walletApp,
    identityService,
  }) => {
    const request = await identityService.createPresentationRequest({
      dcql: { credentials: [sdJwtQuery('texts', CASES['special characters'].type, ['kind'])] },
    });
    await walletApp.openLink(request.link);
    await walletApp.waitForPresentationRequest();
    await walletApp.openCredentialChoice();
    for (const [name, credential] of Object.entries(CASES)) {
      await test.step(name, () => expectCredential(walletApp, credential));
    }
    await walletApp.tapBack();
    await walletApp.declinePresentation();
    await walletApp.waitForHome();
  });

  test(`a credential of ${FIELD_COUNT} fields scrolls to the last one on every screen`, async ({
    walletApp,
    identityService,
  }) => {
    const [first, last] = [FIELD_NAMES[0], FIELD_NAMES[FIELD_COUNT - 1]];
    const expectToScroll = async (): Promise<void> => {
      expect(await walletApp.isTextOnScreen(first), 'the first field').toBe(true);
      expect(await walletApp.isShown(text(last)), 'the last field before scrolling').toBe(false);
      expect(await walletApp.isTextOnScreen(last), 'the last field after scrolling').toBe(true);
    };

    await test.step('the offer', async () => {
      const offer = await identityService.createOffer([LONG_LIST], { issuer: LONG_LIST.issuer });
      await walletApp.openLink(offer.link);
      expect(await walletApp.isShownWithin(text(LONG_LIST.issuedBy), 30_000), 'the issuer').toBe(true);
      await expectToScroll();
      await walletApp.acceptCredentialOffer();
      await walletApp.waitForHome();
    });

    await test.step('Credential Details', async () => {
      await walletApp.tapText(LONG_LIST.title);
      expect(await walletApp.waitForText('Credential Details')).toBe(true);
      await expectToScroll();
      await walletApp.tapBack();
      await walletApp.waitForHome();
    });

    await test.step('the proof request', async () => {
      const request = await identityService.createSdJwtPresentationRequest(LONG_LIST.type, [
        { name: 'kind', values: [LONG_LIST.claims.kind] },
      ]);
      await walletApp.openLink(request.link);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.waitForText(LONG_LIST.title), 'the name').toBe(true);
      await expectToScroll();
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
    });
  });
});
