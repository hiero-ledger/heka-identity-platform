import { NO_NOTIFICATIONS, text, textContaining } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * Home's Notifications area. It lists DIDComm items only: credential offers, proof requests,
 * revocation notices and verified proofs (heka-wallet/app/src/utils/useNotifications.ts); OpenID4VC
 * offers and requests never show there. A DIDComm proof request needs only a connection, so these
 * tests cover proof requests. Credential offers and revocation notices need AnonCreds on a ledger,
 * which this setup does not have.
 *
 * The wallet reaches identity-service's DIDComm endpoint on localhost:3001 (adb reverse). Messages
 * to the wallet go through its mediator, the public Paradym one in the .env.example build, so the
 * backend needs internet access.
 *
 * One wallet for the file: beforeAll onboards it and connects it with the tenant; every test sends
 * its proof requests over that connection and leaves Home with no notification. The last test
 * checks the verifier's records of the requests the test before dismissed.
 */

const VERIFIER_LABEL = 'Playwright E2E Verifier';
// Every special character and some Unicode ones.
const UNUSUAL_LABEL = `~\`!@#$%^&*()-_+=|\\[]{}:;"'<>,./? тест 测试 ♡€ ☺`;
const PROOF_REQUEST = 'Proof request';
const NOTIFICATION_TIMEOUT = 30_000;

test.describe('notifications', () => {
  test.describe.configure({ mode: 'serial' });

  // The wallet's DIDComm connection with the tenant, made in beforeAll.
  let connectionId: string;
  // The proof requests the badge test leaves for the Dismiss test: both dismissed by then.
  let dismissedProofIds: string[] = [];

  test.beforeAll(async ({ walletApp, device, identityService, pin }) => {
    await prepareWallet(walletApp, async () => {
      await device.ensureOnline();
      await walletApp.onboard(pin);
      const invitation = await identityService.createDidCommInvitation(VERIFIER_LABEL);
      await walletApp.openLink(invitation.link);
      connectionId = await identityService.waitForConnection(invitation);
      await walletApp.waitForHome();
    });
  });

  test('a connected wallet has no notifications, only the connection in its chat', async ({
    walletApp,
  }) => {
    expect(
      await walletApp.isShownWithin(text(`You connected with ${VERIFIER_LABEL}`), NOTIFICATION_TIMEOUT),
    ).toBe(true);
    expect(await walletApp.isShown(text(NO_NOTIFICATIONS))).toBe(true);
    expect(await walletApp.notificationCount()).toBe(0);
  });

  test('a proof request shows as a notification, opens, and is gone once declined', async ({
    walletApp,
    identityService,
  }) => {
    const proofId = await test.step('the verifier sends a proof request', async () =>
      identityService.requestDidCommProof(connectionId, ['first_name']),
    );

    await test.step('Home shows the notification, the badge and the chat line', async () => {
      expect(await walletApp.waitForNotification(PROOF_REQUEST, VERIFIER_LABEL)).toBe(true);
      expect(await walletApp.notificationCount()).toBe(1);
      expect(await walletApp.isShown(text('Received a proof request'))).toBe(true);
    });

    await test.step('the notification opens the request', async () => {
      await walletApp.openNotification(PROOF_REQUEST);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.isShown(text(VERIFIER_LABEL))).toBe(true);
      expect(await walletApp.isShown(text('first_name'))).toBe(true);
      // The wallet holds no AnonCreds credential: it can only decline.
      expect(await walletApp.isShareShown()).toBe(false);
    });

    await test.step('decline: the notification is gone and the verifier is told', async () => {
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
      expect(await walletApp.isShownWithin(text(NO_NOTIFICATIONS))).toBe(true);
      expect(await walletApp.notificationCount()).toBe(0);
      expect(await walletApp.isShown(text('Rejected a proof request'))).toBe(true);
      await expect
        .poll(() => identityService.didCommProofState(proofId), { timeout: NOTIFICATION_TIMEOUT })
        .toBe('abandoned');
    });
  });

  test('the badge counts the notifications; Dismiss asks first; they survive a restart', async ({
    walletApp,
    identityService,
    pin,
  }) => {
    await test.step('two proof requests: badge 2, two cards', async () => {
      dismissedProofIds = [
        await identityService.requestDidCommProof(connectionId, ['first_name']),
        await identityService.requestDidCommProof(connectionId, ['last_name']),
      ];
      await expect
        .poll(() => walletApp.notificationCount(), { timeout: NOTIFICATION_TIMEOUT })
        .toBe(2);
      expect(await walletApp.notificationCardCount(PROOF_REQUEST)).toBe(2);
    });

    await test.step("Dismiss, Don't decline: both stay", async () => {
      await walletApp.dismissNotification({ confirm: false });
      expect(await walletApp.notificationCount()).toBe(2);
    });

    await test.step('Dismiss, Yes, decline: one is left', async () => {
      await walletApp.dismissNotification({ confirm: true });
      await expect.poll(() => walletApp.notificationCount(), { timeout: 15_000 }).toBe(1);
      expect(await walletApp.notificationCardCount(PROOF_REQUEST)).toBe(1);
    });

    await test.step('restart and unlock: the notification is still there', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
      expect(await walletApp.waitForNotification(PROOF_REQUEST, VERIFIER_LABEL)).toBe(true);
      expect(await walletApp.notificationCount()).toBe(1);
    });

    await test.step('Dismiss the last one: no notifications', async () => {
      await walletApp.dismissNotification({ confirm: true });
      expect(await walletApp.isShownWithin(text(NO_NOTIFICATIONS))).toBe(true);
      expect(await walletApp.isShown(textContaining('Rejected a proof request'))).toBe(true);
    });
  });

  test('a verifier name with special and Unicode characters shows on the notification and the request', async ({
    walletApp,
    identityService,
  }) => {
    const invitation = await identityService.createDidCommInvitation(UNUSUAL_LABEL);
    await walletApp.openLink(invitation.link);
    const unusualConnectionId = await identityService.waitForConnection(invitation);
    await walletApp.waitForHome();

    await test.step('Home names the contact and the sender of the request', async () => {
      expect(
        await walletApp.isShownWithin(text(`You connected with ${UNUSUAL_LABEL}`), NOTIFICATION_TIMEOUT),
      ).toBe(true);
      await identityService.requestDidCommProof(unusualConnectionId, ['first_name']);
      await expect.poll(() => walletApp.notificationCount(), { timeout: NOTIFICATION_TIMEOUT }).toBe(1);
      // Its card is the first element with this text, its chat the second.
      expect(await walletApp.textCount(UNUSUAL_LABEL), 'the notification and the chat').toBe(2);
    });

    await test.step('the request names the verifier', async () => {
      await walletApp.openNotification(PROOF_REQUEST);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.isShown(text(UNUSUAL_LABEL))).toBe(true);
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
    });
  });

  test('dismissing a notification tells the verifier', async ({ identityService }) => {
    // Known wallet bug. Dismiss on Home declines the request without a problem report
    // (agent.didcomm.proofs.declineRequest without sendProblemReport, in
    // heka-wallet/app/src/components/cards/NotificationCard.tsx), so the verifier's record stays
    // request-sent. Declining on the request screen sends one (AriesPresentationRequest.tsx), and
    // the verifier's record becomes abandoned. Checks the two requests the test before dismissed.
    test.fail();
    expect(dismissedProofIds, 'requests dismissed by the test before').toHaveLength(2);

    for (const proofId of dismissedProofIds) {
      await test.step(`the verifier's record ${proofId} is abandoned`, async () => {
        await expect
          .poll(() => identityService.didCommProofState(proofId), { timeout: NOTIFICATION_TIMEOUT })
          .toBe('abandoned');
      });
    }
  });
});
