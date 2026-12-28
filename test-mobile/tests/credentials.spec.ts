import { CredentialType, IdentityService, PLAYWRIGHT_SD_JWT, SECOND_SD_JWT } from '../api/identity-service';
import { text, WalletApp } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * Credentials on Home, the All credentials list, Credential Details and removing a credential.
 * Needs the local backend. Most of these screens have no test IDs, so their elements are found by
 * their English texts and accessibility labels.
 *
 * One wallet for the file: beforeAll onboards it and issues one credential, which the Details test
 * opens. The removal test removes a credential of a second type, so the other cards stay; the
 * last test adds credentials until Home is full.
 */

// A card's title is its vct, capitalized ("Https://…"), so it is matched without the scheme. The
// first type's title is also part of the second's.
const cardTitle = (type: CredentialType): string => type.vct.replace(/^https?:\/\//, '');
const CARD_TITLE = cardTitle(PLAYWRIGHT_SD_JWT);
const DETAILS_CLAIMS = { first_name: 'Details', last_name: 'Hidden' };
// Home shows at most this many cards, then All credentials (MAX_DISPLAYED_CREDENTIALS in Home.tsx).
const HOME_MAX_CARDS = 3;

/** Issues a credential of the type with these claims and waits until the wallet is back on Home. */
const issueCredential = async (
  walletApp: WalletApp,
  identityService: IdentityService,
  type: CredentialType,
  claims: Record<string, string>,
): Promise<void> => {
  await walletApp.openLink(await identityService.createSdJwtOffer(type, claims));
  await walletApp.acceptCredentialOffer();
  await walletApp.waitForHome();
};

test.describe('credentials', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, identityService, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
      await issueCredential(walletApp, identityService, PLAYWRIGHT_SD_JWT, DETAILS_CLAIMS);
    });
  });

  test('Credential Details hides the claim values until they are shown', async ({ walletApp }) => {
    await test.step('open the card: the claim names show, their values are hidden', async () => {
      await walletApp.openCredential(CARD_TITLE);
      expect(await walletApp.isShown(text('Issued by localhost'))).toBe(true);
      expect(await walletApp.isShown(text('first name'))).toBe(true);
      expect(await walletApp.isShown(text('last name'))).toBe(true);
      expect(await walletApp.hiddenClaimValueCount()).toBe(2);
      expect(await walletApp.isShown(text(DETAILS_CLAIMS.first_name))).toBe(false);
    });

    await test.step('Show on one claim reveals only that value', async () => {
      await walletApp.showFirstClaim();
      expect(await walletApp.isShownWithin(text(DETAILS_CLAIMS.first_name))).toBe(true);
      expect(await walletApp.hiddenClaimValueCount()).toBe(1);
    });

    await test.step('Show all fields reveals every value', async () => {
      await walletApp.toggleAllClaims('Show');
      expect(await walletApp.isShownWithin(text(DETAILS_CLAIMS.last_name))).toBe(true);
      expect(await walletApp.isShown(text(DETAILS_CLAIMS.first_name))).toBe(true);
      expect(await walletApp.hiddenClaimValueCount()).toBe(0);
    });

    await test.step('Hide all fields hides them again', async () => {
      await walletApp.toggleAllClaims('Hide');
      expect(await walletApp.isShownWithin(text('Show all fields'))).toBe(true);
      expect(await walletApp.hiddenClaimValueCount()).toBe(2);
      expect(await walletApp.isShown(text(DETAILS_CLAIMS.first_name))).toBe(false);
    });

    await test.step('Back to Home', async () => {
      await walletApp.tapBack();
      await walletApp.waitForHome();
    });
  });

  test('a removed credential leaves the wallet and can no longer be presented', async ({
    walletApp,
    identityService,
  }) => {
    const removedTitle = cardTitle(SECOND_SD_JWT);

    await test.step('issue a credential of the second type', async () => {
      await issueCredential(walletApp, identityService, SECOND_SD_JWT, {
        first_name: 'To',
        last_name: 'Remove',
      });
    });

    await test.step("Remove, then Don't remove: the credential stays", async () => {
      await walletApp.openCredential(removedTitle);
      await walletApp.removeCredential({ confirm: false });
      expect(await walletApp.isShownWithin(text('Credential Details')), 'still on Details').toBe(true);
    });

    await test.step('Remove, then Remove Credential: the wallet confirms it', async () => {
      await walletApp.removeCredential({ confirm: true });
      expect(
        await walletApp.isShownWithin(text('Credential removed')),
        'the "Credential removed" message',
      ).toBe(true);
    });

    await test.step('the wallet returns to Home: no card of the second type, the other kept', async () => {
      await walletApp.waitForHome();
      expect(await walletApp.isCredentialShown(removedTitle, 5_000)).toBe(false);
      expect(await walletApp.credentialCardCount(CARD_TITLE)).toBe(1);
    });

    await test.step('a request for the removed credential cannot be shared', async () => {
      const request = await identityService.createSdJwtPresentationRequest(SECOND_SD_JWT, [
        'first_name',
      ]);
      await walletApp.openLink(request.link);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.isShareShown(), 'Share').toBe(false);
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
    });
  });

  test(`Home shows up to ${HOME_MAX_CARDS} cards, All credentials lists every credential`, async ({
    walletApp,
    identityService,
  }) => {
    // The wallet holds one credential (from beforeAll); three more make one more than Home shows.
    const credentialCount = HOME_MAX_CARDS + 1;

    await test.step(`issue credentials up to ${credentialCount}`, async () => {
      for (let n = 2; n <= credentialCount; n++) {
        await issueCredential(walletApp, identityService, PLAYWRIGHT_SD_JWT, {
          first_name: 'Card',
          last_name: `Number ${n}`,
        });
      }
    });

    await test.step(`Home shows ${HOME_MAX_CARDS} cards`, async () => {
      expect(await walletApp.credentialCardCount(CARD_TITLE)).toBe(HOME_MAX_CARDS);
    });

    await test.step(`All credentials lists all ${credentialCount}`, async () => {
      await walletApp.openAllCredentials();
      await expect
        .poll(() => walletApp.credentialCardCount(CARD_TITLE), { timeout: 15_000 })
        .toBe(credentialCount);
    });

    await test.step('a credential opens from the list', async () => {
      await walletApp.openCredential(CARD_TITLE);
      expect(await walletApp.isShown(text('first name'))).toBe(true);
    });
  });
});
