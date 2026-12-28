import { id, textContaining } from '../app/wallet-app';
import { expect, mobileTest as test } from '../fixtures/mobile-fixture';

/*
 * Onboarding and the PIN: no backend needed. One wallet for the file: the first test onboards it,
 * the others restart it, change its PIN and lock it. Alerts and the lockout screen have no test
 * IDs, so they are found by their English texts (Bifold's localization).
 */

const WRONG_PIN = '111111';
const NEW_PIN = '527390';
// Bifold's first lockout penalty: 5 wrong PINs lock the wallet for 1 minute.
const WRONG_PINS_BEFORE_LOCKOUT = 5;
const LOCKOUT_TIMEOUT = 90_000;
// Changing the PIN rekeys the wallet store.
const PIN_CHANGE_TIMEOUT = 60_000;

test.describe('onboarding and PIN', () => {
  test.describe.configure({ mode: 'serial' });

  // The wallet's PIN: the configured one, then NEW_PIN once the change PIN test has run.
  let currentPin: string;

  test('fresh wallet: greeting pages, terms, PIN, skip biometrics, Home', async ({
    walletApp,
    pin,
  }) => {
    currentPin = pin;

    await test.step('start the wallet as a fresh install', async () => {
      await walletApp.startFresh();
    });

    await test.step('click Next on every greeting page', async () => {
      const pages = await walletApp.clickThroughGreeting();
      expect(pages, 'greeting pages clicked through').toBeGreaterThan(0);
      expect(await walletApp.isShown(id('OnboardingNext')), 'still on a greeting page').toBe(false);
    });

    await test.step('accept the terms', async () => {
      await walletApp.acceptTerms();
    });

    await test.step('enter the PIN, then a different one to repeat it: "PINs do not match"', async () => {
      await walletApp.enterPin(pin);
      expect(await walletApp.waitForText('Re-enter PIN'), 'the repeat step').toBe(true);
      await walletApp.enterPin(WRONG_PIN);
      expect(await walletApp.waitForText('Invalid PIN'), 'the Invalid PIN alert').toBe(true);
      expect(await walletApp.isShown(textContaining('PINs do not match'))).toBe(true);
      await walletApp.tapText('Okay');
      expect(await walletApp.waitForText('Re-enter PIN'), 'back on the repeat step').toBe(true);
    });

    await test.step('the matching PIN, then skip biometrics', async () => {
      await walletApp.enterPin(pin);
      await walletApp.skipBiometrics();
    });

    await test.step('Home opens', async () => {
      await walletApp.waitForHome();
      expect(await walletApp.isShown(id('TabScan'))).toBe(true);
      expect(await walletApp.isShown(id('TabSettings'))).toBe(true);
    });
  });

  test('a restarted wallet asks for the PIN, which unlocks it', async ({ walletApp }) => {
    await test.step('restart the wallet: it asks for the PIN', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      expect(await walletApp.isShown(id('TabCredentials')), 'Home before the PIN').toBe(false);
    });

    await test.step('the PIN unlocks it', async () => {
      await walletApp.enterPin(currentPin);
      await walletApp.waitForHome();
    });
  });

  test('a changed PIN unlocks the restarted wallet, the old PIN does not', async ({ walletApp }) => {
    const oldPin = currentPin;

    await test.step('Settings → Change PIN: old PIN, then the new PIN twice', async () => {
      await walletApp.openChangePin();
      expect(await walletApp.waitForText('Enter your old PIN')).toBe(true);
      await walletApp.enterPin(oldPin);
      expect(await walletApp.waitForText('Enter a new PIN', 30_000)).toBe(true);
      await walletApp.enterPin(NEW_PIN);
      expect(await walletApp.waitForText('Re-enter the new PIN')).toBe(true);
      await walletApp.enterPin(NEW_PIN);
    });

    await test.step('the wallet confirms the change', async () => {
      expect(
        await walletApp.isShownWithin(textContaining('changed your PIN'), PIN_CHANGE_TIMEOUT),
        'the PIN change confirmation',
      ).toBe(true);
      await walletApp.tapText('Okay');
      currentPin = NEW_PIN;
    });

    await test.step('after a restart the old PIN is rejected', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      await walletApp.enterPin(oldPin);
      expect(await walletApp.waitForText('Incorrect PIN')).toBe(true);
      await walletApp.tapText('Okay');
    });

    await test.step('the new PIN unlocks it', async () => {
      await walletApp.enterPin(NEW_PIN);
      await walletApp.waitForHome();
    });
  });

  test('wrong PINs lock the wallet; after the lockout the right PIN unlocks it', async ({
    walletApp,
  }) => {
    test.slow(); // It waits out the 1-minute lockout.

    await test.step('restart the wallet', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
    });

    await test.step(`${WRONG_PINS_BEFORE_LOCKOUT - 1} wrong PINs: each is rejected, the last one with a lockout warning`, async () => {
      for (let attempt = 1; attempt < WRONG_PINS_BEFORE_LOCKOUT; attempt++) {
        await walletApp.enterPin(WRONG_PIN);
        expect(await walletApp.waitForText('Incorrect PIN'), `alert after wrong PIN ${attempt}`).toBe(
          true,
        );
        if (attempt === WRONG_PINS_BEFORE_LOCKOUT - 1) {
          expect(
            await walletApp.isShown(textContaining('temporarily lock the wallet')),
            'the lockout warning',
          ).toBe(true);
        }
        await walletApp.tapText('Okay');
      }
    });

    await test.step(`wrong PIN ${WRONG_PINS_BEFORE_LOCKOUT} locks the wallet`, async () => {
      await walletApp.enterPin(WRONG_PIN);
      expect(await walletApp.waitForText('Your wallet is temporarily locked')).toBe(true);
    });

    await test.step('after the lockout, Try Again shows the keypad', async () => {
      await walletApp.tapText('Try Again', LOCKOUT_TIMEOUT);
      await walletApp.waitForPinPad();
    });

    await test.step('a wrong PIN after the lockout is only rejected, not locked again', async () => {
      await walletApp.enterPin(WRONG_PIN);
      expect(await walletApp.waitForText('Incorrect PIN')).toBe(true);
      await walletApp.tapText('Okay');
      expect(await walletApp.isShown(textContaining('temporarily locked'))).toBe(false);
    });

    await test.step('the right PIN unlocks the wallet', async () => {
      await walletApp.enterPin(currentPin);
      await walletApp.waitForHome();
    });

    await test.step('the next start asks for the PIN, not the lockout', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      expect(await walletApp.isShown(textContaining('temporarily locked'))).toBe(false);
    });
  });
});
