import { text, textContaining } from '../app/wallet-app';
import { expect, mobileTest as test, prepareWallet } from '../fixtures/mobile-fixture';

/*
 * Chats and contacts over a DIDComm connection: messages, a proof request opened from the chat,
 * renaming and removing the contact. Like notifications.spec.ts, it needs the local backend and
 * internet access (the wallet's mediator is the public Paradym one).
 *
 * identity-service has no API for messages, so the message tests check the wallet only, not that
 * the message arrived.
 *
 * One wallet and one contact for the file. The last test removes the contact.
 */

const CONTACT = 'Playwright E2E Contact';
const RENAMED = 'Renamed Contact';
const MESSAGE = 'Hello from Playwright';
const NO_CONTACTS = 'Your Contacts is empty!';

test.describe('chats', () => {
  test.describe.configure({ mode: 'serial' });

  let connectionId: string;

  test.beforeAll(async ({ walletApp, device, identityService, pin }) => {
    await prepareWallet(walletApp, async () => {
      await device.ensureOnline();
      await walletApp.onboard(pin);
      const invitation = await identityService.createDidCommInvitation(CONTACT);
      await walletApp.openLink(invitation.link);
      connectionId = await identityService.waitForConnection(invitation);
      await walletApp.waitForHome();
    });
  });

  test('a sent message shows in the chat and on Home, also after a restart', async ({
    walletApp,
    pin,
  }) => {
    await test.step('send a message', async () => {
      await walletApp.openChat(CONTACT);
      expect(await walletApp.isShown(textContaining('You connected with'))).toBe(true);
      await walletApp.typeMessage(MESSAGE);
      await walletApp.tapSend();
      expect(await walletApp.isShownWithin(text(MESSAGE)), 'the message in the chat').toBe(true);
    });

    await test.step('Home shows it as the last message', async () => {
      await walletApp.tapBack();
      await walletApp.waitForHome();
      expect(await walletApp.isShownWithin(text(MESSAGE))).toBe(true);
    });

    await test.step('restart: the message is kept', async () => {
      await walletApp.restart();
      await walletApp.waitForPinPad();
      await walletApp.enterPin(pin);
      await walletApp.waitForHome();
      await walletApp.openChat(CONTACT);
      expect(await walletApp.isShownWithin(text(MESSAGE))).toBe(true);
      await walletApp.tapBack();
      await walletApp.waitForHome();
    });
  });

  test('a message of only spaces or line breaks cannot be sent', async ({ walletApp }) => {
    await walletApp.openChat(CONTACT);
    expect(await walletApp.isSendEnabled(), 'Send with an empty field').toBe(false);

    for (const [name, blank] of [
      ['spaces', '   '],
      ['line breaks', '\n\n'],
    ]) {
      await test.step(name, async () => {
        await walletApp.typeMessage(blank);
        expect(await walletApp.isSendEnabled(), `Send with only ${name}`).toBe(false);
      });
    }

    await test.step('with a letter, Send is enabled', async () => {
      await walletApp.typeMessage('a');
      expect(await walletApp.isSendEnabled()).toBe(true);
    });
    await walletApp.tapBack();
    await walletApp.waitForHome();
  });

  test('a proof request opens from the chat; declined, the chat says so', async ({
    walletApp,
    identityService,
  }) => {
    await identityService.requestDidCommProof(connectionId, ['first_name']);
    await walletApp.openChat(CONTACT);

    await test.step('the request in the chat opens the Proof Request screen', async () => {
      await walletApp.tapText('Proof request', 30_000);
      await walletApp.waitForPresentationRequest();
      expect(await walletApp.isShown(text('first_name'))).toBe(true);
    });

    await test.step('decline it: the chat shows it as declined', async () => {
      await walletApp.declinePresentation();
      await walletApp.waitForHome();
      await walletApp.openChat(CONTACT);
      expect(await walletApp.isShownWithin(text('Declined'))).toBe(true);
      await walletApp.tapBack();
      await walletApp.waitForHome();
    });
  });

  test('a contact can be renamed; an empty name is refused', async ({ walletApp }) => {
    await walletApp.openChat(CONTACT);
    await walletApp.chooseContactAction('Rename');

    await test.step('an empty name is refused', async () => {
      await walletApp.setContactName('');
      expect(await walletApp.waitForText("Contact name can't be empty")).toBe(true);
      await walletApp.tapText('Okay');
    });

    await test.step('the new name shows in the chat, on Home and in Contacts', async () => {
      await walletApp.setContactName(RENAMED);
      expect(await walletApp.waitForText(RENAMED), 'the chat title').toBe(true);
      await walletApp.tapBack();
      await walletApp.waitForHome();
      expect(await walletApp.isShownWithin(text(RENAMED)), 'on Home').toBe(true);
      expect(await walletApp.isShown(text(CONTACT)), 'the old name on Home').toBe(false);

      await walletApp.openSettings();
      await walletApp.tapLabel('Contacts');
      expect(await walletApp.waitForText(RENAMED), 'in Contacts').toBe(true);
      await walletApp.tapBack();
      await walletApp.tapId('TabCredentials');
      await walletApp.waitForHome();
    });
  });

  test('a removed contact leaves Home and Contacts', async ({ walletApp }) => {
    await walletApp.openChat(RENAMED);

    await test.step("Delete, then Don't remove: the contact stays", async () => {
      await walletApp.chooseContactAction('Delete');
      expect(await walletApp.waitForText('Remove this Contact')).toBe(true);
      await walletApp.tapText("Don't remove");
      expect(await walletApp.isShownWithin(text(RENAMED)), 'still in the chat').toBe(true);
    });

    await test.step('Delete, then Remove contact: gone from Home', async () => {
      await walletApp.chooseContactAction('Delete');
      await walletApp.tapText('Remove contact');
      await walletApp.waitForHome();
      await expect.poll(() => walletApp.isShown(text(RENAMED)), { timeout: 15_000 }).toBe(false);
    });

    await test.step('Contacts is empty', async () => {
      await walletApp.openSettings();
      await walletApp.tapLabel('Contacts');
      expect(await walletApp.waitForText(NO_CONTACTS)).toBe(true);
    });
  });
});
