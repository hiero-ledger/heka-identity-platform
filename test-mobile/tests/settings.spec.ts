import { id, text, textContaining } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * The Settings tab and the app information it shows. Change PIN is in onboarding-pin.spec.ts.
 * Needs no backend. One wallet for the file, onboarded in beforeAll; every test starts on the
 * Settings tab and ends there. The last test relies on the developer mode the one before turns on.
 * Turning biometrics on is in biometrics.spec.ts. Not covered: Send a proof request (needs a DIDComm
 * connection and AnonCreds) and Scan my QR code.
 */

// Taps on "Powered by" that turn developer mode on (TOUCH_COUNT_TO_ENABLE_DEV_MODE + 1 in
// heka-wallet/app/src/screens/Settings.tsx).
const DEVELOPER_MODE_TAPS = 10;
const INTRODUCTION_PAGES = 4;

test.describe('settings', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
    });
  });

  test.beforeEach(async ({ walletApp }) => {
    await walletApp.openSettings();
  });

  test('Settings lists its items and the installed version', async ({ walletApp, installedApp }) => {
    await test.step('the sections and items of a fresh wallet', async () => {
      for (const header of ['App settings', 'Information']) {
        expect(await walletApp.isShown(text(header)), header).toBe(true);
      }
      for (const item of [
        'Contacts',
        'What are contacts?',
        'Biometrics',
        'Language',
        'Change PIN',
        'Terms of use',
        'Introduction',
        'Logs',
      ]) {
        expect(await walletApp.isLabelShown(item), item).toBe(true);
      }
      expect(await walletApp.isShown(text('Off')), 'Biometrics: Off').toBe(true);
      expect(await walletApp.isShown(text('English')), 'Language: English').toBe(true);
      expect(await walletApp.isShown('~Developer options')).toBe(false);
    });

    await test.step(`the footer shows version ${installedApp.versionName}, build ${installedApp.versionCode}`, async () => {
      const footer = `Version ${installedApp.versionName} Build ${installedApp.versionCode}`;
      expect(await walletApp.isShownWithin(text(footer)), footer).toBe(true);
    });
  });

  test('Contacts is empty, and What are contacts? explains them', async ({ walletApp }) => {
    await test.step('Contacts: none yet', async () => {
      await walletApp.tapLabel('Contacts');
      expect(await walletApp.waitForText('Your Contacts is empty!')).toBe(true);
      await walletApp.tapBack();
    });

    await test.step('What are contacts?', async () => {
      await walletApp.tapLabel('What are contacts?');
      expect(await walletApp.waitForText('What are Contacts?')).toBe(true);
      expect(await walletApp.isShown(text('Get offered new credentials'))).toBe(true);
      await walletApp.tapBack();
      expect(await walletApp.isLabelShown('Powered by')).toBe(true);
    });
  });

  test('Biometrics cannot be turned on without biometrics on the device', async ({ walletApp }) => {
    await walletApp.tapLabel('Biometrics');
    expect(await walletApp.waitForText('Use biometrics to unlock the app')).toBe(true);
    expect(await walletApp.isShown(textContaining('Biometrics is not currently setup'))).toBe(true);

    await test.step('the toggle sends the user to the device settings', async () => {
      await walletApp.tapLabel('Toggle Biometrics');
      expect(await walletApp.waitForText('Biometrics use')).toBe(true);
      expect(await walletApp.isShown('~Open settings')).toBe(true);
      await walletApp.tapLabel('Close');
    });

    await test.step('Biometrics stays Off', async () => {
      await walletApp.tapBack();
      expect(await walletApp.isShownWithin(text('Off'))).toBe(true);
    });
  });

  test('the language changes at once and is kept after a restart', async ({ walletApp, pin }) => {
    await test.step('French', async () => {
      await walletApp.tapLabel('Language');
      await walletApp.tapLabel('French');
      expect(await walletApp.waitForText('Langue')).toBe(true);
      await walletApp.tapBack();
      expect(await walletApp.waitForText('Paramètres')).toBe(true);
      // The list redraws in the new language after the title.
      expect(await walletApp.isShownWithin(text('Français'))).toBe(true);
    });

    await test.step('restart and unlock: still French', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
      expect(await walletApp.isShownWithin(text("Vous n'avez pas de notifications"))).toBe(true);
    });

    await test.step('Portuguese, then back to English', async () => {
      await walletApp.tapId('TabSettings');
      await walletApp.tapLabel('Langue');
      await walletApp.tapLabel('Portugais');
      await walletApp.tapBack();
      expect(await walletApp.waitForText('Configurações')).toBe(true);
      await walletApp.tapLabel('Idioma');
      await walletApp.tapLabel('Inglês');
      await walletApp.tapBack();
      expect(await walletApp.waitForText('App settings')).toBe(true);
      expect(await walletApp.isShownWithin(text('English'))).toBe(true);
    });
  });

  test('Terms of use and Introduction can be read again', async ({ walletApp }) => {
    await test.step('Terms of use: the agreement, with Back and no Accept', async () => {
      await walletApp.tapLabel('Terms of use');
      expect(await walletApp.waitForText('User License Agreement')).toBe(true);
      expect(await walletApp.isShown(id('Accept'))).toBe(false);
      await walletApp.tapBack();
      expect(await walletApp.isLabelShown('Introduction')).toBe(true);
    });

    await test.step(`Introduction: ${INTRODUCTION_PAGES} pages, Done returns to Settings`, async () => {
      await walletApp.tapLabel('Introduction');
      for (let page = 1; page < INTRODUCTION_PAGES; page++) {
        await walletApp.nextPage();
      }
      await walletApp.tapLabel('Done');
      expect(await walletApp.isShownWithin(text('App settings'))).toBe(true);
    });
  });

  test('Logs are shared as a file', async ({ walletApp, installedApp }) => {
    await walletApp.tapLabel('Logs');
    await test.step('the Android share sheet offers one log file', async () => {
      expect(await walletApp.waitForText('Sharing 1 file')).toBe(true);
      expect(
        await walletApp.isShown(textContaining(`log-heka-wallet-${installedApp.versionName}-Android-`)),
      ).toBe(true);
      await walletApp.pressSystemBack();
      expect(await walletApp.isShownWithin(text('App settings'))).toBe(true);
    });
  });

  test('developer mode: 10 taps on Powered by; verifier capability adds Proof requests', async ({
    walletApp,
  }) => {
    await test.step('9 taps: no Developer options yet', async () => {
      await walletApp.tapLabelTimes('Powered by', DEVELOPER_MODE_TAPS - 1);
      expect(await walletApp.isShown('~Developer options')).toBe(false);
    });

    await test.step('the 10th tap: Developer options', async () => {
      await walletApp.tapLabelTimes('Powered by', 1);
      expect(await walletApp.isLabelShown('Developer options')).toBe(true);
    });

    await test.step('turn on the verifier capability', async () => {
      await walletApp.tapLabel('Developer options');
      expect(await walletApp.waitForText('Use Verifier capability?')).toBe(true);
      await walletApp.tapId('ToggleVerifierCapability');
      await walletApp.tapBack();
    });

    await test.step('Settings has Proof requests and Data retention', async () => {
      expect(await walletApp.isShownWithin(text('Send a proof request'))).toBe(true);
      expect(await walletApp.isLabelShown('Data retention')).toBe(true);
    });
  });

  test('with connection inviter on, the wallet can be renamed', async ({ walletApp, pin }) => {
    await test.step('Developer options (on since the test before): connection inviter', async () => {
      await walletApp.tapLabel('Developer options');
      await walletApp.tapId('ToggleConnectionInviterCapabilitySwitch');
      await walletApp.tapBack();
    });

    await test.step('Settings shows the default name and Scan my QR code', async () => {
      expect(await walletApp.isShownWithin(textContaining('My Wallet - '))).toBe(true);
      expect(await walletApp.isLabelShown('Scan my QR code')).toBe(true);
    });

    await test.step('an empty name is refused', async () => {
      await walletApp.tapLabel('Edit wallet name');
      await walletApp.setWalletName('');
      expect(await walletApp.waitForText("Wallet name can't be empty")).toBe(true);
      await walletApp.tapText('Okay');
    });

    await test.step('rename: Settings shows the new name, also after a restart', async () => {
      await walletApp.setWalletName('Playwright Wallet');
      expect(await walletApp.isShownWithin(text('Playwright Wallet'))).toBe(true);
      await walletApp.restart();
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
      await walletApp.openSettings();
      expect(await walletApp.isShownWithin(text('Playwright Wallet'))).toBe(true);
    });
  });
});
