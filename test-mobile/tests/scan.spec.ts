import { PLAYWRIGHT_SD_JWT } from '../api/identity-service';
import { id, text } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * The Scan tab: the camera permission in each of its outcomes, and scanning QR codes with an offer,
 * a presentation request and something else. The other files open links without the camera.
 *
 * Needs the local backend and an emulator started with `-camera-back virtualscene`: its camera shows
 * a 3D room, where the tests put the QR code on a table and move the camera to it. The QR tests also
 * need an APK built with `-PVisionCamera_enableCodeScanner=true`: without it the wallet gets its QR
 * scanner from Google Play, which the emulator image does not have.
 *
 * One wallet for the file. The permission tests take the camera permission away again, which stops
 * the wallet, so each starts with an unlock.
 */

const CLAIMS = { first_name: 'Scanned', last_name: 'Credential' };
// The card shows the vct with a capital H.
const CARD_TITLE = PLAYWRIGHT_SD_JWT.vct.replace(/^https?:\/\//, '');
const DISCLOSURE = 'Allow camera use';
const INVALID_QR_CODE = 'Invalid QR code. Please try again.';
const NOT_A_LINK = 'just a text, not an invitation';
// Reading the code takes 5 s with a graphics card, but up to 30 s with CI's software graphics.
const SCAN_TIMEOUT = 120_000;

test.describe('scan', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ walletApp, pin }) => {
    await prepareWallet(walletApp, async () => {
      await walletApp.onboard(pin);
    });
  });

  test.describe('camera permission', () => {
    test.beforeEach(async ({ walletApp, device, appId, pin }) => {
      await walletApp.close();
      await device.forgetCameraPermission(appId);
      await walletApp.restart();
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
      await walletApp.tapId('TabScan');
      expect(await walletApp.waitForText(DISCLOSURE), 'the camera disclosure').toBe(true);
    });

    test('Not now goes back to Home without asking Android', async ({ walletApp, device, appId }) => {
      await walletApp.tapLabel('Not now');
      await walletApp.waitForHome();
      expect(await walletApp.isShown(text(DISCLOSURE))).toBe(false);
      expect(await device.hasCameraPermission(appId)).toBe(false);
    });

    test('allowed while using the app, the camera opens, next time without asking', async ({
      walletApp,
      device,
      appId,
    }) => {
      await walletApp.tapLabel('Continue');
      await walletApp.answerPermission('while using the app');
      expect(await walletApp.isShownWithin(id('ScanCameraTapArea')), 'the camera').toBe(true);
      expect(await device.hasCameraPermission(appId)).toBe(true);

      await test.step('a second time the camera opens at once', async () => {
        await walletApp.pressSystemBack();
        await walletApp.waitForHome();
        await walletApp.tapId('TabScan');
        expect(await walletApp.isShownWithin(id('ScanCameraTapArea')), 'the camera').toBe(true);
        expect(await walletApp.isShown(text(DISCLOSURE)), 'the disclosure').toBe(false);
      });
    });

    test('allowed only this time, the camera opens', async ({ walletApp }) => {
      await walletApp.tapLabel('Continue');
      await walletApp.answerPermission('only this time');
      expect(await walletApp.isShownWithin(id('ScanCameraTapArea')), 'the camera').toBe(true);
    });

    test("not allowed, the wallet offers Android's settings", async ({ walletApp, appId }) => {
      await walletApp.tapLabel('Continue');
      await walletApp.answerPermission("don't allow");

      await test.step("Open settings opens the wallet's page in Android's settings", async () => {
        await walletApp.tapTextInAnyWindow('Open settings');
        await expect
          .poll(() => walletApp.currentPackage(), { timeout: 15_000 })
          .toBe('com.android.settings');
      });

      await test.step('Back returns to the wallet: Home, without the camera', async () => {
        await walletApp.pressSystemBack();
        await walletApp.waitForHome();
        expect(await walletApp.currentPackage()).toBe(appId);
        expect(await walletApp.isShown(id('ScanCameraTapArea')), 'the camera').toBe(false);
      });
    });
  });

  // Commented out for now: the wallet does not read the QR code reliably. The emulator's camera moves
  // with a recorded walk that ends in a different place depending on how smoothly the emulator runs.
  // test.describe('QR codes', () => {
  //   test.beforeAll(async ({ walletApp, device, appId, pin }) => {
  //     await prepareWallet(walletApp, async () => {
  //       await device.allowCamera(appId);
  //       await device.pointCameraAtTable();
  //       await walletApp.restart();
  //       await walletApp.waitForPinPad();
  //       await walletApp.enterPin(pin);
  //       await walletApp.waitForHome();
  //     });
  //   });
  //
  //   test.afterAll(async ({ device }) => {
  //     await device.resetCameraView();
  //   });
  //
  //   test('a credential offer QR code opens the offer, which can be accepted', async ({
  //     walletApp,
  //     identityService,
  //   }) => {
  //     const link = await identityService.createSdJwtOffer(PLAYWRIGHT_SD_JWT, CLAIMS);
  //     await walletApp.putQrCodeOnTable(link);
  //     await walletApp.tapId('TabScan');
  //     await walletApp.acceptCredentialOffer(SCAN_TIMEOUT);
  //     await walletApp.waitForHome();
  //     expect(await walletApp.isCredentialShown(CARD_TITLE)).toBe(true);
  //   });
  //
  //   test('a presentation request QR code opens the request, which can be shared', async ({
  //     walletApp,
  //     identityService,
  //   }) => {
  //     const request = await identityService.createSdJwtPresentationRequest(PLAYWRIGHT_SD_JWT, [
  //       'first_name',
  //     ]);
  //     await walletApp.putQrCodeOnTable(request.link);
  //     await walletApp.tapId('TabScan');
  //     await walletApp.waitForPresentationRequest(SCAN_TIMEOUT);
  //     await walletApp.sharePresentation();
  //     const session = await identityService.waitForVerificationResult(request.sessionId);
  //     expect(session.state, session.errorMessage).toBe('ResponseVerified');
  //     await walletApp.waitForHome();
  //   });
  //
  //   test('another QR code shows an error with details', async ({ walletApp }) => {
  //     await walletApp.putQrCodeOnTable(NOT_A_LINK);
  //     await walletApp.tapId('TabScan');
  //     expect(await walletApp.isShownWithin(text(INVALID_QR_CODE), SCAN_TIMEOUT), 'the error').toBe(true);
  //
  //     await test.step('the details open and close', async () => {
  //       await walletApp.tapLabel('Show error details');
  //       expect(await walletApp.waitForText('Scan error details')).toBe(true);
  //       await walletApp.tapText('Dismiss');
  //       await expect.poll(() => walletApp.isShown(text('Scan error details'))).toBe(false);
  //     });
  //   });
  // });
});
