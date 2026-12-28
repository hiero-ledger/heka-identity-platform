import { PLAYWRIGHT_SD_JWT } from '../api/identity-service';
import { id } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * An offer link opened while the wallet cannot show it at once: the wallet is closed, or it waits
 * for the PIN. After the unlock the offer has to open. The other files open links in an unlocked
 * wallet. Needs the local backend. One wallet for the file, onboarded in beforeAll.
 */

const CLAIMS = { first_name: 'Playwright', last_name: 'Links' };
const OFFER_AFTER_UNLOCK_TIMEOUT = 30_000;

test.describe('links', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
    });
  });

  // Known wallet bug, in both tests: the link is lost and the unlocked wallet shows Home. The wallet
  // replaces Bifold's link handler, which keeps a link until the unlock and reads the one the app was
  // started with, by its own (heka-wallet/app/src/utils/useDeeplinks.ts), which does neither. Remove
  // test.fail() when it is fixed.

  test('an offer link opened while the wallet waits for the PIN shows the offer after the unlock', async ({
    walletApp,
    identityService,
    pin,
  }) => {
    test.fail();
    const link = await identityService.createSdJwtOffer(PLAYWRIGHT_SD_JWT, CLAIMS);
    await walletApp.restart();
    await walletApp.waitForPinPad();
    await walletApp.openLink(link);

    await test.step('the wallet still asks for the PIN', async () => {
      await walletApp.waitForPinPad();
      expect(await walletApp.isShown(id('AcceptCredentialOffer'))).toBe(false);
    });

    await test.step('after the PIN the offer opens', async () => {
      await walletApp.enterPin(pin);
      expect(
        await walletApp.isShownWithin(id('DeclineCredentialOffer'), OFFER_AFTER_UNLOCK_TIMEOUT),
        'the credential offer',
      ).toBe(true);
    });
  });

  test('an offer link opened while the wallet is closed shows the offer after the unlock', async ({
    walletApp,
    identityService,
    pin,
  }) => {
    test.fail();
    const link = await identityService.createSdJwtOffer(PLAYWRIGHT_SD_JWT, CLAIMS);
    await walletApp.close();

    await test.step('the link starts the wallet, which asks for the PIN', async () => {
      await walletApp.openLink(link);
      await walletApp.waitForPinPad();
    });

    await test.step('after the PIN the offer opens', async () => {
      await walletApp.enterPin(pin);
      expect(
        await walletApp.isShownWithin(id('DeclineCredentialOffer'), OFFER_AFTER_UNLOCK_TIMEOUT),
        'the credential offer',
      ).toBe(true);
    });
  });
});
