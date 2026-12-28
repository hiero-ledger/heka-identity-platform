import { id, text } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * Unlocking the wallet with a fingerprint: enabled at onboarding, a wrong finger, cancelled, turned
 * off and on again in Settings. Needs an emulator (its fingerprint sensor takes console commands),
 * but no backend.
 *
 * beforeAll gives the phone a screen lock and a fingerprint, and afterAll removes both: the other
 * files expect a phone without them (settings.spec.ts checks that biometrics cannot be turned on).
 */

const SCREEN_LOCK_PIN = '1111';
const ENROLLED_FINGER = 1;
const OTHER_FINGER = 2;
// Android's fingerprint dialog, with the wallet's title.
const PROMPT = text('Wallet Unlock');
const TOGGLE = 'Toggle Biometrics';

test.describe('biometrics', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, device, pin }) => {
    await device.setScreenLock(SCREEN_LOCK_PIN);
    await prepareWallet(walletApp, async () => {
      await walletApp.enrollFingerprint(device, SCREEN_LOCK_PIN, ENROLLED_FINGER);
      await walletApp.startFresh();
      await walletApp.clickThroughGreeting();
      await walletApp.acceptTerms();
      await walletApp.createPin(pin);
    });
  });

  test.afterAll(async ({ device }) => {
    await device.removeScreenLock(SCREEN_LOCK_PIN);
  });

  test('enabled at onboarding, the fingerprint unlocks the wallet', async ({ walletApp, device }) => {
    await test.step('turn it on and finish the onboarding', async () => {
      await walletApp.tapLabel(TOGGLE);
      await walletApp.tapId('Continue');
      await walletApp.waitForHome();
    });

    await test.step('restart: the fingerprint opens Home, without the PIN', async () => {
      await walletApp.restart();
      expect(await walletApp.isShownWithin(PROMPT, 60_000), 'the fingerprint dialog').toBe(true);
      await device.touchFingerprintSensor(ENROLLED_FINGER);
      await walletApp.waitForHome();
    });
  });

  test('another finger does not unlock the wallet', async ({ walletApp, device }) => {
    await walletApp.restart();
    expect(await walletApp.isShownWithin(PROMPT, 60_000), 'the fingerprint dialog').toBe(true);
    await device.touchFingerprintSensor(OTHER_FINGER);
    expect(await walletApp.isShownWithin(id('TabCredentials'), 10_000), 'Home').toBe(false);
    expect(await walletApp.isShown(PROMPT), 'the fingerprint dialog').toBe(true);

    await test.step('the enrolled finger still does', async () => {
      await device.touchFingerprintSensor(ENROLLED_FINGER);
      await walletApp.waitForHome();
    });
  });

  test('with the fingerprint cancelled, the PIN unlocks the wallet', async ({ walletApp, pin }) => {
    await walletApp.restart();
    expect(await walletApp.isShownWithin(PROMPT, 60_000), 'the fingerprint dialog').toBe(true);
    await walletApp.tapText('Cancel');
    await walletApp.waitForPinPad();
    expect(await walletApp.isShown(id('TabCredentials')), 'Home').toBe(false);
    expect(await walletApp.isLabelShown('Unlock with biometrics')).toBe(true);
    await walletApp.enterPin(pin);
    await walletApp.waitForHome();
  });

  test('turned off in Settings, the wallet asks only for the PIN', async ({ walletApp, pin }) => {
    await test.step('turning it off needs the PIN', async () => {
      await walletApp.openSettings();
      await walletApp.tapLabel('Biometrics');
      await walletApp.tapLabel(TOGGLE);
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      expect(await walletApp.waitForText('Use biometrics to unlock the app')).toBe(true);
    });

    await test.step('restart: the PIN keypad, no fingerprint dialog', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      expect(await walletApp.isShownWithin(PROMPT, 5_000), 'the fingerprint dialog').toBe(false);
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
    });
  });

  test('turned on in Settings, the fingerprint unlocks the wallet', async ({
    walletApp,
    device,
    pin,
  }) => {
    await test.step('turning it on needs the PIN', async () => {
      await walletApp.openSettings();
      await walletApp.tapLabel('Biometrics');
      await walletApp.tapLabel(TOGGLE);
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      expect(await walletApp.waitForText('Use biometrics to unlock the app')).toBe(true);
    });

    await test.step('restart: the fingerprint opens Home', async () => {
      await walletApp.restart();
      expect(await walletApp.isShownWithin(PROMPT, 60_000), 'the fingerprint dialog').toBe(true);
      await device.touchFingerprintSensor(ENROLLED_FINGER);
      await walletApp.waitForHome();
    });
  });
});
