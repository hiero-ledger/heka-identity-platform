import { toBuffer } from 'qrcode';
import type { Device } from './device';

/**
 * The Heka Wallet app on the device, driven through an Appium session (UiAutomator2).
 *
 * Elements are found by their test IDs. On Android a React Native testID is the resource-id; Bifold's
 * testIdWithKey prefixes it with com.ariesbifold:id/.
 */
export const id = (key: string): string => `id=com.ariesbifold:id/${key}`;

/**
 * An element by the text it shows. For screens and alerts without test IDs; the texts are the
 * wallet's English ones (Bifold's localization), so these lookups need the device in English.
 */
export const text = (shown: string): string => `android=new UiSelector().text("${escaped(shown)}")`;

/** The text inside a UiSelector's quotes. UiAutomator2 takes a backslash as it is. */
const escaped = (shown: string): string => shown.replaceAll('"', '\\"');

/** An element whose text contains the part, e.g. a sentence in an alert's message. */
export const textContaining = (part: string): string =>
  `android=new UiSelector().textContains("${part}")`;

/** The element whose resource-id is com.ariesbifold:id/<key>, scrolled into view if needed. */
const scrolledTo = (key: string): string =>
  'android=new UiScrollable(new UiSelector().scrollable(true))' +
  `.scrollIntoView(new UiSelector().resourceId("com.ariesbifold:id/${key}"))`;

// A debug build on an emulator needs over 30 s to start its JS.
const APP_START_TIMEOUT = 120_000;
// The splash screen starts the wallet agent before Home appears.
const HOME_TIMEOUT = 120_000;
const STEP_TIMEOUT = 15_000;
// Often the first screen opened after boot, when the CI emulator is at its slowest.
const ENROLMENT_START_TIMEOUT = 60_000;
// The wallet fetches the offer and the issuer's metadata before it shows the offer.
const OFFER_TIMEOUT = 30_000;
// The wallet requests the credential from the issuer after Accept.
const ISSUANCE_TIMEOUT = 30_000;
// The wallet fetches the request and resolves the verifier's DID before it shows the request, and
// sends the presentation after Share.
const PRESENTATION_TIMEOUT = 30_000;
// How Credential Details shows a claim value until Show is tapped.
/** Home's Notifications text when there are none. */
export const NO_NOTIFICATIONS = "You don't have notifications";
const HIDDEN_VALUE = '••••••••••';
// The greeting pages: 4 on the current build, with room for more.
const MAX_GREETING_PAGES = 6;
// Wait on Android's "<app> isn't responding" dialog.
const ANR_WAIT = 'id=android:id/aerr_wait';
// A chat's elements; its menu and Send have no Bifold test IDs.
const CHAT_MENU = '~ConnectionMenu';
const MESSAGE_INPUT = 'android=new UiSelector().className("android.widget.EditText")';
const SEND_MESSAGE = '~send';
const ANDROID_KEYCODE_HOME = 3;
// Android's fingerprint settings show their buttons in capitals.
const CONSENT_MORE = 'android=new UiSelector().textMatches("(?i)more")';
const CONSENT_AGREE = 'android=new UiSelector().textMatches("(?i)i agree")';
const MAX_ENROLMENT_TOUCHES = 10;
const permissionButton = (name: string): string =>
  `id=com.android.permissioncontroller:id/permission_${name}_button`;
const PERMISSION_ANSWERS = {
  'while using the app': permissionButton('allow_foreground_only'),
  'only this time': permissionButton('allow_one_time'),
  "don't allow": permissionButton('deny'),
};
const MAX_PERMISSION_TAPS = 3;
const PERMISSION_CLOSE_TIMEOUT = 5_000;
// Time for a page or screen change to finish before the next lookup.
const PAGE_TRANSITION_MS = 1_000;

export class WalletApp {
  constructor(
    private readonly driver: WebdriverIO.Browser,
    private readonly appId: string,
  ) {}

  /** Whether the element is on screen now; false also when it disappears while being checked. */
  async isShown(selector: string): Promise<boolean> {
    return this.driver
      .$(selector)
      .isDisplayed()
      .catch(() => false);
  }

  /** Stops the wallet and clears its data, as a fresh install, then starts it. */
  async startFresh(): Promise<void> {
    await this.driver.execute('mobile: terminateApp', { appId: this.appId });
    await this.driver.execute('mobile: clearApp', { appId: this.appId });
    // Clearing the app's data revokes its runtime permissions.
    await this.driver.execute('mobile: changePermissions', {
      permissions: 'all',
      appPackage: this.appId,
      action: 'grant',
    });
    await this.driver.execute('mobile: activateApp', { appId: this.appId });
  }

  /** Taps Next on every greeting page; returns how many pages there were. */
  async clickThroughGreeting(): Promise<number> {
    await this.waitPastSystemDialogs(id('OnboardingNext'), APP_START_TIMEOUT);
    let pages = 0;
    // Each page renders its own Next button, so it is looked up again on every page.
    while ((await this.isShown(id('OnboardingNext'))) && pages < MAX_GREETING_PAGES) {
      try {
        await this.driver.$(id('OnboardingNext')).click();
      } catch (error) {
        // A slow emulator can still show the last page's button after the tap that left the page.
        if (await this.isShown(id('OnboardingNext'))) {
          throw error;
        }
        break;
      }
      pages++;
      await this.driver.pause(PAGE_TRANSITION_MS);
    }

    return pages;
  }

  async acceptTerms(): Promise<void> {
    // Accept is below the terms text.
    await this.tap(scrolledTo('Accept'));
  }

  /** Creates the PIN: enters it, then repeats it. */
  async createPin(pin: string): Promise<void> {
    for (let round = 0; round < 2; round++) {
      await this.enterPin(pin);
      // The repeat screen has the same keypad: let it replace the first one.
      await this.driver.pause(PAGE_TRANSITION_MS);
    }
  }

  async enterPin(pin: string): Promise<void> {
    await this.driver.$(id(`PinKey${pin[0]}`)).waitForDisplayed({ timeout: STEP_TIMEOUT });
    for (const digit of pin) {
      await this.driver.$(id(`PinKey${digit}`)).click();
    }
  }

  /** Stops the wallet and starts it again; its data is kept, so it asks for the PIN. */
  async restart(): Promise<void> {
    await this.driver.execute('mobile: terminateApp', { appId: this.appId });
    await this.driver.execute('mobile: activateApp', { appId: this.appId });
  }

  /** Waits for a PIN keypad: the unlock screen after a restart, or a PIN create/change step. */
  async waitForPinPad(timeout = APP_START_TIMEOUT): Promise<void> {
    await this.waitPastSystemDialogs(id('PinKey0'), timeout);
  }

  /** Waits for an element with this text (e.g. an alert's title) and tells whether it appeared. */
  async waitForText(shown: string, timeout = STEP_TIMEOUT): Promise<boolean> {
    return this.isShownWithin(text(shown), timeout);
  }

  /** Waits for the element and tells whether it appeared. */
  async isShownWithin(selector: string, timeout = STEP_TIMEOUT): Promise<boolean> {
    return this.driver
      .$(selector)
      .waitForDisplayed({ timeout })
      .then(() => true)
      .catch(() => false);
  }

  /** Taps the element with this text, e.g. an alert's Okay or the lockout's Try Again. */
  async tapText(shown: string, timeout = STEP_TIMEOUT): Promise<void> {
    await this.tap(text(shown), timeout);
  }

  /** How many elements on the screen show this text. */
  async textCount(shown: string): Promise<number> {
    return (await this.driver.$$(text(shown)).getElements()).length;
  }

  /** Whether the screen shows this text, after scrolling to it if needed. */
  async isTextOnScreen(shown: string): Promise<boolean> {
    await this.scrollToText(shown);

    return this.isShown(text(shown));
  }

  /** Settings tab → Change PIN, scrolled to if the list is longer than the screen. */
  async openChangePin(): Promise<void> {
    await this.tap(id('TabSettings'));
    await this.tap(
      'android=new UiScrollable(new UiSelector().scrollable(true))' +
        '.scrollIntoView(new UiSelector().text("Change PIN"))',
    );
  }

  async skipBiometrics(): Promise<void> {
    await this.tap(id('SkipBiometrics'));
  }

  async waitForHome(): Promise<void> {
    await this.waitPastSystemDialogs(id('TabCredentials'), HOME_TIMEOUT);
  }

  /** A fresh wallet through onboarding to Home: greeting, terms, PIN, no biometrics. */
  async onboard(pin: string): Promise<void> {
    await this.startFresh();
    await this.clickThroughGreeting();
    await this.acceptTerms();
    await this.createPin(pin);
    await this.skipBiometrics();
    await this.waitForHome();
  }

  /**
   * Opens a link in the wallet as the OS would after a QR scan, e.g. an openid-credential-offer://
   * offer. Sent to the wallet's package, so Android does not ask which app should open it.
   */
  async openLink(url: string): Promise<void> {
    await this.driver.execute('mobile: deepLink', { url, package: this.appId });
  }

  /** Waits for the Credential Offer screen and accepts the offer; returns when it is stored. */
  async acceptCredentialOffer(timeout = OFFER_TIMEOUT): Promise<void> {
    await this.tapAcceptOffer(timeout);
    await this.closeOfferConfirmation();
  }

  /** On the Credential Offer screen: Accept, without waiting for the credential. */
  async tapAcceptOffer(timeout = OFFER_TIMEOUT): Promise<void> {
    const accept = id('AcceptCredentialOffer');
    // Scrolling before the screen opens swipes over Home, where a slow emulator can take the swipe
    // for a tap on a credential card.
    await this.driver.$(text('Credential Offer')).waitForDisplayed({
      timeout,
      timeoutMsg: `The wallet opened no Credential Offer screen in ${timeout} ms`,
    });
    await this.driver.pause(PAGE_TRANSITION_MS);
    // Accept is below the credential's fields: with many of them, only scrolling makes it exist.
    await this.driver.waitUntil(
      async () =>
        (await this.isShown(accept)) ||
        (await this.driver.$(scrolledTo('AcceptCredentialOffer')).isExisting()),
      { timeout, interval: 1_000, timeoutMsg: `The wallet showed no offer in ${timeout} ms` },
    );
    // The screen keeps sliding after the scroll: a tap at once only stops it.
    await this.driver.pause(PAGE_TRANSITION_MS);
    await this.tap(accept);
  }

  /** Waits for "Your credential is ready to go." and closes it with Done. */
  async closeOfferConfirmation(): Promise<void> {
    await this.tap(id('CredentialOfferDone'), ISSUANCE_TIMEOUT);
  }

  /**
   * Waits for the Proof Request screen and shares the credentials the wallet chose, then closes the
   * confirmation. The screen shows Share only when the wallet has a credential for every requested
   * item. Its buttons have no test IDs: Share is found by its accessibility label, Done by its text.
   */
  async sharePresentation(): Promise<void> {
    await this.tapShare();
    await this.tap('//*[@text="Done"]', PRESENTATION_TIMEOUT);
  }

  /** Taps Share on the Proof Request screen, without waiting for the outcome. */
  /** Taps Share on the request screen, scrolling to it: a long request puts it below the screen. */
  async tapShare(): Promise<void> {
    await this.waitForPresentationRequest();
    try {
      await this.driver.waitUntil(async () => this.scrollToLabel('Share'), {
        timeout: PRESENTATION_TIMEOUT,
        interval: 1_000,
      });
    } catch {
      throw new Error(
        `The wallet showed no Share button in ${PRESENTATION_TIMEOUT} ms: the request did not open, ` +
          'or the wallet has no credential that matches it.',
      );
    }
    await this.driver.$('~Share').click();
  }

  /** Waits for the Proof Request screen; its title has no test ID, so it is found by its text. */
  async waitForPresentationRequest(timeout = PRESENTATION_TIMEOUT): Promise<void> {
    await this.driver.$(text('Proof Request')).waitForDisplayed({ timeout });
  }

  /** Whether the Proof Request screen offers Share (it does only for a request it can satisfy). */
  async isShareShown(): Promise<boolean> {
    return this.scrollToLabel('Share');
  }

  /**
   * On the request screen, picks another of the matching credentials: Change credential, then the
   * one whose first name is this value.
   */
  async changeCredential(firstName: string): Promise<void> {
    await this.openCredentialChoice();
    await this.tap(
      'android=new UiScrollable(new UiSelector().scrollable(true))' +
        `.scrollIntoView(new UiSelector().descriptionContains("first name, ${firstName}"))`,
    );
    await this.waitForPresentationRequest();
  }

  /** On the request screen: Change credential, which lists the matching credentials. */
  async openCredentialChoice(): Promise<void> {
    await this.scrollToLabel('Change credential');
    await this.tap('~Change credential');
    await this.waitForText('Choose a credential');
  }

  /** Declines the open Proof Request and confirms ("Yes, decline"). */
  async declinePresentation(): Promise<void> {
    await this.scrollToLabel('Decline');
    await this.tap('~Decline');
    await this.confirmDecline('Decline proof request?');
  }

  /** Waits for the Credential Offer screen, declines the offer and confirms ("Yes, decline"). */
  async declineCredentialOffer(): Promise<void> {
    await this.tap(id('DeclineCredentialOffer'), OFFER_TIMEOUT);
    await this.confirmDecline('Decline credential offer?');
  }

  /**
   * Waits for the wallet's error alert with this title and returns its details: the line with the
   * error code and the cause, e.g. "Error code: 1035 … status '404'". Closes nothing.
   */
  async errorDetails(title: string, timeout = OFFER_TIMEOUT): Promise<string> {
    await this.driver.$(text(title)).waitForDisplayed({ timeout });

    return this.driver.$(textContaining('Error code:')).getText();
  }

  /**
   * How many credential cards with this title are on screen: on Home (at most 3) or in the All
   * credentials list. A card's accessibility label starts with its title, e.g. the vct.
   */
  async credentialCardCount(title: string): Promise<number> {
    return (await this.driver.$$(`//*[contains(@content-desc, "${title}")]`).getElements()).length;
  }

  /** Home's credential row scrolls sideways; its last item, All credentials, opens the full list. */
  async openAllCredentials(): Promise<void> {
    await this.driver
      .$(
        'android=new UiScrollable(new UiSelector().className("android.widget.HorizontalScrollView"))' +
          '.setAsHorizontalList().scrollIntoView(new UiSelector().text("All credentials"))',
      )
      .waitForExist({ timeout: STEP_TIMEOUT });
    // The row keeps sliding after the scroll: a tap at once can land on a card instead.
    await this.driver.pause(PAGE_TRANSITION_MS);
    await this.tapText('All credentials');
  }

  /** Taps the first credential card with this title (Home or the list): Credential Details opens. */
  async openCredential(title: string): Promise<void> {
    await this.tap(`//*[contains(@content-desc, "${title}")]`);
    await this.driver.$(text('Credential Details')).waitForDisplayed({ timeout: STEP_TIMEOUT });
  }

  /** On Credential Details: how many claim values are hidden ("••••••••••"). */
  async hiddenClaimValueCount(): Promise<number> {
    return (await this.driver.$$(text(HIDDEN_VALUE)).getElements()).length;
  }

  /** On Credential Details: Show on the first hidden claim. */
  async showFirstClaim(): Promise<void> {
    await this.tap('~Show');
  }

  /** On Credential Details: "Show all fields" or "Hide all fields". */
  async toggleAllClaims(action: 'Show' | 'Hide'): Promise<void> {
    await this.tapText(`${action} all fields`);
  }

  /**
   * On Credential Details: menu → Remove, then the confirmation's "Remove Credential" or, with
   * `confirm: false`, "Don't remove".
   */
  async removeCredential({ confirm }: { confirm: boolean }): Promise<void> {
    // Not a Bifold test ID: the menu's testID is the bare "CredentialMenu".
    await this.tap('~CredentialMenu');
    await this.tapText('Remove');
    await this.driver
      .$(text('Remove credential from your wallet'))
      .waitForDisplayed({ timeout: STEP_TIMEOUT });
    await this.tap(confirm ? '~Remove Credential' : text("Don't remove"));
  }

  /** Home's Notifications count: the badge next to the title, 0 when the list is empty. */
  async notificationCount(): Promise<number> {
    if (await this.isShown(text(NO_NOTIFICATIONS))) {
      return 0;
    }
    const badge = this.driver.$('//*[@text="Notifications"]/following::*[@text!=""][1]');

    return Number(await badge.getText());
  }

  /** How many notification cards of this kind Home shows, e.g. "Proof request". */
  async notificationCardCount(kind: string): Promise<number> {
    return (await this.driver.$$(`//*[starts-with(@content-desc, "${kind}, ")]`).getElements()).length;
  }

  /** Waits for a notification card of this kind from this sender on Home. */
  async waitForNotification(kind: string, from: string, timeout = PRESENTATION_TIMEOUT): Promise<boolean> {
    return this.isShownWithin(
      `//*[starts-with(@content-desc, "${kind}, ") and contains(@content-desc, "${from}")]`,
      timeout,
    );
  }

  /** Opens the first notification card of this kind. */
  async openNotification(kind: string): Promise<void> {
    await this.tap(`(//*[starts-with(@content-desc, "${kind}, ")])[1]`);
  }

  /** Taps Dismiss on the first notification card, then confirms the decline or keeps it. */
  async dismissNotification({ confirm }: { confirm: boolean }): Promise<void> {
    await this.tap('(//*[@content-desc="Dismiss"])[1]');
    if (confirm) {
      await this.confirmDecline('Decline proof request?');
    } else {
      await this.tap(text("Don't decline"));
    }
  }

  /** The device screen, as a PNG. */
  async screenshot(): Promise<Buffer> {
    return Buffer.from(await this.driver.takeScreenshot(), 'base64');
  }

  /** The current screen's element tree (UiAutomator XML). */
  async pageSource(): Promise<string> {
    return this.driver.getPageSource();
  }

  /** Opens the Settings tab. */
  async openSettings(): Promise<void> {
    await this.tap(id('TabSettings'));
    await this.driver.$('~Powered by').waitForDisplayed({ timeout: STEP_TIMEOUT });
  }

  /** Taps the element with this test ID (com.ariesbifold:id/<key>). */
  async tapId(key: string): Promise<void> {
    await this.tap(id(key));
  }

  /** Taps the element with this accessibility label, scrolling to it first if the screen scrolls. */
  async tapLabel(label: string): Promise<void> {
    await this.scrollToLabel(label);
    await this.tap(`~${label}`);
  }

  /** Whether the element with this accessibility label shows, after scrolling to it if needed. */
  async isLabelShown(label: string): Promise<boolean> {
    return this.scrollToLabel(label);
  }

  /** Taps the element with this accessibility label this many times, without waiting in between. */
  async tapLabelTimes(label: string, times: number): Promise<void> {
    const element = this.driver.$(`~${label}`);
    await element.waitForDisplayed({ timeout: STEP_TIMEOUT });
    for (let i = 0; i < times; i++) {
      await element.click();
    }
  }

  /** The screen's Back button (the arrow in the header, or a Back button on the page). */
  async tapBack(): Promise<void> {
    await this.tap('(//*[@content-desc="Back"])[1]');
  }

  /** On Name your wallet: replaces the name and taps Save. */
  async setWalletName(name: string): Promise<void> {
    await this.saveName(name);
  }

  /** On Edit contact name: replaces the name and taps Save. */
  async setContactName(name: string): Promise<void> {
    await this.saveName(name);
  }

  private async saveName(name: string): Promise<void> {
    const input = this.driver.$(id('NameInput'));
    await input.waitForDisplayed({ timeout: STEP_TIMEOUT });
    await input.clearValue();
    if (name) {
      await input.setValue(name);
    }
    await this.tapText('Save');
  }

  /** Taps Next on a paged screen (e.g. Introduction) and waits until the next page has settled. */
  async nextPage(): Promise<void> {
    await this.tapLabel('Next');
    // A tap while the page still slides is lost (seen on the slower CI emulator).
    await this.driver.pause(PAGE_TRANSITION_MS);
  }

  /** Presses Android's Back key. */
  async pressSystemBack(): Promise<void> {
    await this.driver.back();
  }

  /** Stops the wallet, as swiping it away does; its data is kept. */
  async close(): Promise<void> {
    await this.driver.execute('mobile: terminateApp', { appId: this.appId });
  }

  /** Sends the wallet to the background (Android's Home key); it keeps running. */
  async sendToBackground(): Promise<void> {
    await this.driver.execute('mobile: pressKey', { keycode: ANDROID_KEYCODE_HOME });
  }

  /** Brings the running wallet back to the foreground. */
  async bringToForeground(): Promise<void> {
    await this.driver.execute('mobile: activateApp', { appId: this.appId });
  }

  /** The package of the app on screen, e.g. to see that Android's settings opened. */
  async currentPackage(): Promise<string> {
    return this.driver.execute('mobile: getCurrentPackage', {});
  }

  /** Answers Android's own permission dialog. */
  async answerPermission(answer: keyof typeof PERMISSION_ANSWERS): Promise<void> {
    const button = PERMISSION_ANSWERS[answer];
    // A slow emulator can lose the tap while the dialog opens: then the dialog stays. It also needs
    // a moment to close it: a second tap too early would land on the wallet.
    for (let taps = 0; taps < MAX_PERMISSION_TAPS; taps++) {
      await this.tap(button);
      const closed = await this.driver
        .$(button)
        .waitForDisplayed({ timeout: PERMISSION_CLOSE_TIMEOUT, reverse: true })
        .catch(() => false);
      if (closed) {
        return;
      }
    }
    throw new Error(`The permission dialog stayed after ${MAX_PERMISSION_TAPS} taps on "${answer}"`);
  }

  /**
   * Taps the element with this text in any window on the screen. After Android's permission dialog,
   * UiAutomator can keep reading the window behind the wallet's popup, where the text is missing.
   */
  async tapTextInAnyWindow(shown: string): Promise<void> {
    await this.driver.updateSettings({ enableMultiWindows: true });
    try {
      await this.tapText(shown);
    } finally {
      await this.driver.updateSettings({ enableMultiWindows: false });
    }
  }

  /**
   * Adds a fingerprint in Android's settings; the phone must have this screen lock PIN. The wallet
   * is not involved, but the Appium session is needed to walk through the settings screens.
   */
  async enrollFingerprint(device: Device, screenLockPin: string, finger: number): Promise<void> {
    await device.openFingerprintEnrolment();
    await this.waitPastSystemDialogs(text('Re-enter your PIN'), ENROLMENT_START_TIMEOUT);
    await device.typeAndEnter(screenLockPin);
    // The consent text is longer than the screen: its button is More until the end.
    await this.driver.$(text('Set up Pixel Imprint')).waitForDisplayed({ timeout: STEP_TIMEOUT });
    while (!(await this.isShownWithin(CONSENT_AGREE, 2_000))) {
      await this.tap(CONSENT_MORE);
    }
    await this.tap(CONSENT_AGREE);
    await this.driver.$(text('Touch the sensor')).waitForDisplayed({ timeout: STEP_TIMEOUT });
    for (let touch = 0; touch < MAX_ENROLMENT_TOUCHES; touch++) {
      await device.touchFingerprintSensor(finger);
      if (await this.isShownWithin(text('Fingerprint added'), 2_000)) {
        return;
      }
    }
    throw new Error(`Android did not add the fingerprint after ${MAX_ENROLMENT_TOUCHES} touches`);
  }

  /** Puts a QR code with this content on the table in the emulator camera's 3D room. */
  async putQrCodeOnTable(content: string): Promise<void> {
    const png = await toBuffer(content, { width: 1000, margin: 4 });
    await this.driver.execute('mobile: injectEmulatorCameraImage', {
      payload: png.toString('base64'),
    });
  }

  /** On Home: opens the chat with this contact. */
  async openChat(contact: string): Promise<void> {
    await this.scrollToText(contact);
    await this.tapText(contact);
    await this.driver.$(CHAT_MENU).waitForDisplayed({ timeout: STEP_TIMEOUT });
  }

  /** In a chat: replaces the text of the message field. */
  async typeMessage(message: string): Promise<void> {
    await this.driver.$(MESSAGE_INPUT).setValue(message);
  }

  /** In a chat: whether Send can be tapped. */
  async isSendEnabled(): Promise<boolean> {
    return this.driver.$(SEND_MESSAGE).isEnabled();
  }

  async tapSend(): Promise<void> {
    await this.tap(SEND_MESSAGE);
  }

  /** In a chat: opens the contact's menu and taps Rename or Delete. */
  async chooseContactAction(action: 'Rename' | 'Delete'): Promise<void> {
    await this.tap(CHAT_MENU);
    await this.tapText(action);
  }

  /** Scrolls the screen until an element with this text shows. */
  private async scrollToText(shown: string): Promise<void> {
    if (await this.isShown(text(shown))) {
      return;
    }
    await this.driver
      .$(
        'android=new UiScrollable(new UiSelector().scrollable(true))' +
          `.scrollIntoView(new UiSelector().text("${escaped(shown)}"))`,
      )
      .isExisting();
    await this.driver.pause(PAGE_TRANSITION_MS);
  }

  private async confirmDecline(title: string): Promise<void> {
    await this.driver.$(text(title)).waitForDisplayed({ timeout: STEP_TIMEOUT });
    await this.tap(text('Yes, decline'));
  }

  /** Whether Home shows a credential card whose title contains the text (e.g. its vct). */
  async isCredentialShown(text: string, timeout = STEP_TIMEOUT): Promise<boolean> {
    return this.driver
      .$(`//*[contains(@text, "${text}")]`)
      .waitForDisplayed({ timeout })
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Whether the element with this accessibility label shows, after scrolling the screen to it if the
   * screen scrolls.
   */
  private async scrollToLabel(label: string): Promise<boolean> {
    if (await this.isShown(`~${label}`)) {
      return true;
    }
    await this.driver
      .$(
        'android=new UiScrollable(new UiSelector().scrollable(true))' +
          `.scrollIntoView(new UiSelector().description("${label}"))`,
      )
      .isExisting();
    // The screen keeps sliding after the scroll: a tap at once only stops it.
    await this.driver.pause(PAGE_TRANSITION_MS);

    return this.isShown(`~${label}`);
  }

  /**
   * Waits for the element during the long waits (app start, Home, the PIN keypad), tapping Wait on
   * an Android "<app> isn't responding" dialog if one covers the screen. Slow emulators, as on CI,
   * show one for the system launcher right after boot.
   */
  private async waitPastSystemDialogs(selector: string, timeout: number): Promise<void> {
    await this.driver.waitUntil(
      async () => {
        if (await this.isShown(selector)) {
          return true;
        }
        if (await this.isShown(ANR_WAIT)) {
          await this.driver.$(ANR_WAIT).click().catch(() => undefined);
        }

        return false;
      },
      { timeout, interval: 1_000, timeoutMsg: `${selector} still not displayed after ${timeout}ms` },
    );
  }

  private async tap(selector: string, timeout = STEP_TIMEOUT): Promise<void> {
    const element = this.driver.$(selector);
    await element.waitForDisplayed({ timeout });
    await element.click();
  }
}
