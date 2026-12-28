import {
  CredentialType,
  PLAYWRIGHT_SD_JWT,
  SECOND_SD_JWT,
  W3cCredentialType,
} from '../api/identity-service';
import { text, WalletApp } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * Credential offers (OpenID4VCI): accept, decline, offers by reference and by value, reused and
 * unknown offers, an unreachable issuer, several credentials in one offer, other formats and the
 * transaction code. Needs the local backend, from the repository root:
 *   docker compose --profile keycloak up -d --build postgres keycloak heka-identity-service
 *
 * One wallet for the file, onboarded in beforeAll. The tests that must store nothing run first,
 * while Home has no card; then each accepted offer adds one. The known-bug tests run last, so a
 * screen they leave behind cannot affect the others.
 */

const CLAIMS = { first_name: 'Playwright', last_name: 'Issuance' };
const OFFER_ERROR = 'Unable to fetch credential offer.';
// A card's title is its vct, capitalized ("Https://…"), so it is matched without the scheme.
const cardTitle = (type: CredentialType): string => type.vct.replace(/^https?:\/\//, '');
// How long to look for a card that must not be there.
const ABSENT_CARD_TIMEOUT = 5_000;

const PLAYWRIGHT_JWT_VC: W3cCredentialType = {
  id: 'PlaywrightE2EJwtVc',
  format: 'jwt_vc_json',
  types: ['VerifiableCredential', 'PlaywrightE2ECredential'],
};

const PLAYWRIGHT_LDP_VC: W3cCredentialType = {
  id: 'PlaywrightE2ELdpVc',
  format: 'ldp_vc',
  types: ['VerifiableCredential', 'PlaywrightE2ECredential'],
  context: ['https://www.w3.org/2018/credentials/v1'],
};

/** identity-service bug that blocks setting up a W3C credential type, see the tests below. */
const W3C_ISSUER_BUG =
  "identity-service rejects jwt_vc_json, jwt_vc_json-ld and ldp_vc issuer metadata: the DTOs' " +
  '`credential_definition` (heka-identity-service/src/openid4vc/issuer/dto/common/credential.ts) ' +
  'has no class-validator decorator, so the global ValidationPipe (whitelist, forbidNonWhitelisted) ' +
  'answers 400 "property credential_definition should not exist".';

/** Cards of the test type on Home (at most 3 show; the file stays within that). */
const cardCount = (walletApp: WalletApp): Promise<number> =>
  walletApp.credentialCardCount(cardTitle(PLAYWRIGHT_SD_JWT));

test.describe('issuance', () => {
  test.describe.configure({ mode: 'serial' });

  // The link of the offer the wallet accepted, for the test that opens it again.
  let acceptedOfferLink: string;

  test.beforeAll(async ({ walletApp, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
    });
  });

  test('an offer from an issuer that cannot be reached shows a network error', async ({
    walletApp,
  }) => {
    // Port 3999: nothing listens there, and the fixture maps no device port to it.
    const unreachable =
      'openid-credential-offer://?credential_offer_uri=' +
      encodeURIComponent('http://localhost:3999/oid4vci/did:key:unreachable/offers/unreachable');

    await test.step('open the offer: the wallet cannot fetch it', async () => {
      await walletApp.openLink(unreachable);
      const details = await walletApp.errorDetails(OFFER_ERROR);
      expect(details).toContain('Error code: 1035');
      expect(details).toContain('Network request failed');
      await walletApp.tapText('Okay');
    });

    await test.step('Home shows no credential', async () => {
      await walletApp.waitForHome();
      expect(await cardCount(walletApp)).toBe(0);
    });
  });

  test('an offer link the issuer does not know shows an error', async ({
    walletApp,
    identityService,
  }) => {
    await test.step('open a link to an offer that does not exist', async () => {
      const { link } = await identityService.createSdJwtOfferSession(PLAYWRIGHT_SD_JWT, CLAIMS);
      // The same issuer, an offer id it never created.
      const unknown = link.replace(/offers%2F[0-9a-f-]+/, 'offers%2F00000000-0000-0000-0000-000000000000');
      expect(unknown, 'the offer id was replaced').not.toBe(link);
      await walletApp.openLink(unknown);
    });

    await test.step('the wallet says it could not fetch the offer (404)', async () => {
      const details = await walletApp.errorDetails(OFFER_ERROR);
      expect(details).toContain('Error code: 1035');
      expect(details).toContain("status '404'");
      await walletApp.tapText('Okay');
    });

    await test.step('Home shows no credential', async () => {
      await walletApp.waitForHome();
      expect(await cardCount(walletApp)).toBe(0);
    });
  });

  test('a declined offer is not stored', async ({ walletApp, identityService }) => {
    await test.step('open an offer and decline it', async () => {
      await walletApp.openLink(await identityService.createSdJwtOffer(PLAYWRIGHT_SD_JWT, CLAIMS));
      await walletApp.declineCredentialOffer();
    });

    await test.step('Home shows no credential', async () => {
      await walletApp.waitForHome();
      expect(
        await walletApp.isCredentialShown(cardTitle(PLAYWRIGHT_SD_JWT), ABSENT_CARD_TIMEOUT),
        'a card for the declined offer',
      ).toBe(false);
    });
  });

  test('an SD-JWT offer is accepted and stored', async ({ walletApp, identityService }) => {
    acceptedOfferLink = await test.step('create an SD-JWT offer in identity-service', async () =>
      identityService.createSdJwtOffer(PLAYWRIGHT_SD_JWT, CLAIMS),
    );

    await test.step('open the offer in the wallet and accept it', async () => {
      await walletApp.openLink(acceptedOfferLink);
      await walletApp.acceptCredentialOffer();
    });

    await test.step('Home shows the new credential', async () => {
      await walletApp.waitForHome();
      expect(
        await walletApp.isCredentialShown(cardTitle(PLAYWRIGHT_SD_JWT)),
        `a card for ${PLAYWRIGHT_SD_JWT.vct} on Home`,
      ).toBe(true);
      expect(await cardCount(walletApp)).toBe(1);
    });
  });

  test('an accepted offer link cannot be used again', async ({ walletApp }) => {
    await test.step('the link of the accepted offer again: the issuer no longer has it (404)', async () => {
      await walletApp.openLink(acceptedOfferLink);
      const details = await walletApp.errorDetails(OFFER_ERROR);
      expect(details).toContain('Error code: 1035');
      expect(details).toContain("status '404'");
      await walletApp.tapText('Okay');
    });

    await test.step('Home still has one card', async () => {
      await walletApp.waitForHome();
      expect(await cardCount(walletApp)).toBe(1);
    });
  });

  test('an offer passed by value is accepted; opening it again fails', async ({
    walletApp,
    identityService,
  }) => {
    const byValue = await test.step('create an offer and pass it by value', async () =>
      identityService.byValue(await identityService.createSdJwtOfferSession(PLAYWRIGHT_SD_JWT, CLAIMS)),
    );

    await test.step('open the offer and accept it: a second card', async () => {
      await walletApp.openLink(byValue);
      await walletApp.acceptCredentialOffer();
      await walletApp.waitForHome();
      await expect.poll(() => cardCount(walletApp)).toBe(2);
    });

    await test.step('the same offer again: its pre-authorized code is used up', async () => {
      await walletApp.openLink(byValue);
      expect(await walletApp.waitForText(OFFER_ERROR, 30_000), OFFER_ERROR).toBe(true);
      await walletApp.tapText('Okay');
      await walletApp.waitForHome();
      expect(await cardCount(walletApp), 'cards after the second try').toBe(2);
    });
  });

  test('an offer of two credentials stores only the first', async ({ walletApp, identityService }) => {
    // The wallet requests only the offer's first credential configuration ("TODO: Support batch
    // issuance" in heka-wallet/app/src/credentials/useOpenIdHandlers.ts) and says nothing about the
    // rest. This test records that; when the wallet requests every offered credential, change it to
    // expect both cards.
    const offer = await test.step('create one offer of two SD-JWT credential types', async () =>
      identityService.createOffer([
        { type: PLAYWRIGHT_SD_JWT, claims: CLAIMS },
        { type: SECOND_SD_JWT, claims: { first_name: 'Second', last_name: 'Credential' } },
      ]),
    );

    await test.step('the offer screen shows the first credential only', async () => {
      await walletApp.openLink(offer.link);
      expect(await walletApp.isShownWithin(text('first name'), 30_000)).toBe(true);
      expect(await walletApp.isShown(text(CLAIMS.first_name))).toBe(true);
      expect(await walletApp.isShown(text('Second'))).toBe(false);
    });

    await test.step('after Accept, Home has a third card of the first type, none of the second', async () => {
      await walletApp.acceptCredentialOffer();
      await walletApp.waitForHome();
      await expect.poll(() => cardCount(walletApp)).toBe(3);
      expect(
        await walletApp.isCredentialShown(cardTitle(SECOND_SD_JWT), ABSENT_CARD_TIMEOUT),
        'a card for the second credential',
      ).toBe(false);
    });
  });

  test('a jwt_vc_json credential is accepted', async ({ walletApp, identityService }) => {
    // Blocked by the backend, not the wallet: remove test.fail() when identity-service accepts the
    // type. Then check what the card's title is (no vct: probably the credential type).
    test.info().annotations.push({ type: 'blocked', description: W3C_ISSUER_BUG });
    test.fail();

    const offer = await test.step('create a jwt_vc_json offer', async () =>
      identityService.createOffer([{ type: PLAYWRIGHT_JWT_VC, claims: CLAIMS }]),
    );

    await test.step('open the offer and accept it', async () => {
      await walletApp.openLink(offer.link);
      await walletApp.acceptCredentialOffer();
      await walletApp.waitForHome();
    });
  });

  test('an ldp_vc offer is refused as an unsupported format', async ({
    walletApp,
    identityService,
  }) => {
    // Blocked by the backend, like jwt_vc_json. The expected message is from the wallet's code
    // (useOpenIdHandlers.ts: ldp_vc is not in WALLET_SUPPORTED_CREDENTIAL_FORMATS); it has not been
    // seen on a device yet.
    test.info().annotations.push({ type: 'blocked', description: W3C_ISSUER_BUG });
    test.fail();

    const offer = await test.step('create an ldp_vc offer', async () =>
      identityService.createOffer([{ type: PLAYWRIGHT_LDP_VC, claims: CLAIMS }]),
    );

    await test.step('open the offer: the wallet says it does not support the format', async () => {
      await walletApp.openLink(offer.link);
      const details = await walletApp.errorDetails(OFFER_ERROR);
      expect(details).toContain('No supported credential format');
      await walletApp.tapText('Okay');
    });
  });

  test('an offer with a transaction code asks for the code', async ({ walletApp, identityService }) => {
    // Known wallet bug: identity-service sends the OID4VCI `tx_code` grant parameter, but the wallet
    // checks only the older `user_pin_required` (heka-wallet/app/src/screens/
    // OpenIdCredentialOffer.tsx). It never asks for the code, and the token request fails with
    // "requires a 'tx_code' … but the 'txCode' parameter was not provided". Remove test.fail() when
    // the wallet is fixed; the test then has to pass.
    test.fail();

    const offer = await test.step('open an offer that needs a 4-digit transaction code', async () => {
      const created = await identityService.createSdJwtOfferSession(PLAYWRIGHT_SD_JWT, CLAIMS, {
        txCodeLength: 4,
      });
      expect(created.txCode, 'the issuer returned the transaction code').toBeTruthy();
      await walletApp.openLink(created.link);

      return created;
    });

    await test.step('the wallet asks for the code', async () => {
      expect(
        await walletApp.isShownWithin(text('Please enter credential PIN'), 30_000),
        `the transaction code prompt (the code is ${offer.txCode})`,
      ).toBe(true);
    });
  });
});
