import { id, textContaining } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * The wallet locks itself after 5 minutes without use (Bifold's defaultAutoLockTime; the wallet has
 * no setting for it): in the background, with the phone locked, and left open. Needs no backend.
 *
 * On its return to the foreground the wallet compares clock times, so those tests move the device
 * clock forward instead of waiting. Left open it uses a timer, which only a real wait can test.
 */

const AUTO_LOCK_MINUTES = 5;
const LOCKED_MESSAGE = `You were locked out after ${AUTO_LOCK_MINUTES} minute(s) of inactivity.`;
// Real time in the background before the clock moves: the wallet notes that it left the foreground
// only once it has stopped its message pickup, and does not lock on a return before that.
const SETTLE_MS = 10_000;
const settle = (): Promise<void> => new Promise(done => setTimeout(done, SETTLE_MS));
const IDLE_LOCK_TIMEOUT = (AUTO_LOCK_MINUTES + 1) * 60_000;

test.describe('auto-lock', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
    });
  });

  test.beforeEach(async ({ walletApp }) => {
    // A touch starts the 5 minutes again, at the real time: the test before may have left the
    // wallet with a last use in its moved clock.
    await walletApp.tapId('TabCredentials');
    await walletApp.waitForHome();
  });

  test('back from the background before 5 minutes, the wallet is still unlocked', async ({
    walletApp,
    device,
  }) => {
    await walletApp.sendToBackground();
    await settle();
    await device.withClockForward(AUTO_LOCK_MINUTES - 2, async () => {
      await walletApp.bringToForeground();
      await walletApp.waitForHome();
      // Give a wrong lock time to show.
      expect(await walletApp.isShownWithin(id('PinKey0'), 5_000), 'the PIN keypad').toBe(false);
    });
  });

  test('after 5 minutes in the background the wallet asks for the PIN', async ({
    walletApp,
    device,
    pin,
  }) => {
    await walletApp.sendToBackground();
    await settle();
    await device.withClockForward(AUTO_LOCK_MINUTES + 1, async () => {
      await walletApp.bringToForeground();
      await walletApp.waitForPinPad();
      expect(await walletApp.isShownWithin(textContaining(LOCKED_MESSAGE)), LOCKED_MESSAGE).toBe(true);
      expect(await walletApp.isShown(id('TabCredentials')), 'Home before the PIN').toBe(false);
    });

    await test.step('the PIN unlocks it', async () => {
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
    });
  });

  test('after 5 minutes with the phone locked the wallet asks for the PIN', async ({
    walletApp,
    device,
    pin,
  }) => {
    await device.lock();
    await settle();
    await device.withClockForward(AUTO_LOCK_MINUTES + 1, async () => {
      await device.unlock();
      await walletApp.waitForPinPad();
      expect(await walletApp.isShown(id('TabCredentials')), 'Home before the PIN').toBe(false);
    });

    await test.step('the PIN unlocks it', async () => {
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
    });
  });

  test('left open without a touch, the wallet locks after 5 minutes', async ({ walletApp, pin }) => {
    test.setTimeout(IDLE_LOCK_TIMEOUT + 180_000);
    // A touch, which starts the 5 minutes again.
    await walletApp.openSettings();
    const lastTouch = Date.now();

    await walletApp.waitForPinPad(IDLE_LOCK_TIMEOUT);
    const idleMinutes = (Date.now() - lastTouch) / 60_000;
    expect(idleMinutes, 'minutes until the lock').toBeGreaterThan(AUTO_LOCK_MINUTES - 0.5);

    await walletApp.enterPin(pin);
    await walletApp.waitForHome();
  });
});
