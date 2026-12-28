import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { test, TestInfo } from '@playwright/test';
import { remote } from 'webdriverio';
import { IdentityService } from '../api/identity-service';
import { Device } from '../app/device';
import { WalletApp } from '../app/wallet-app';

const run = promisify(execFile);

/** Device, app and backend settings; the values come from playwright.config.ts. */
export interface MobileOptions {
  platform: 'android';
  appiumHost: string;
  appiumPort: number;
  deviceId: string;
  appId: string;
  /** The 6-digit PIN the tests set up. */
  pin: string;
  /** adb, for port mappings on the device. */
  adbPath: string;
  /**
   * The Android SDK folder on the machine the emulator runs on, for the camera moves that come with
   * the emulator. Only the scan tests use it.
   */
  emulatorSdkRoot: string;
  backend: BackendOptions;
}

/** The installed wallet's version, as Android reports it (dumpsys package). */
export interface InstalledApp {
  versionName: string;
  versionCode: string;
}

export interface BackendOptions {
  identityServiceUrl: string;
  tokenUrl: string;
  /** A client-credentials client whose token can issue: Admin, OrgAdmin, OrgManager or Issuer. */
  clientId: string;
  clientSecret: string;
  /**
   * Ports the wallet reaches on its own localhost: identity-service's API, its DIDComm endpoint and
   * its OID4VC endpoint, which the invitations and offer links point to, and Keycloak. Mapped to the same ports where adb runs.
   */
  devicePorts: number[];
}

/** Fixtures that live for a whole worker, so a test file can share one wallet between its tests. */
interface WorkerFixtures {
  walletApp: WalletApp;
  identityService: IdentityService;
  installedApp: InstalledApp;
  device: Device;
}

/**
 * The Appium session, the backend client and the options live for the whole worker: a test file
 * prepares its wallet once, in beforeAll, and its tests continue from there. Each fixture starts
 * only when something uses it.
 */
export const mobileTest = test.extend<{ failureArtifacts: void }, MobileOptions & WorkerFixtures>({
  platform: ['android', { option: true, scope: 'worker' }],
  appiumHost: ['127.0.0.1', { option: true, scope: 'worker' }],
  appiumPort: [4723, { option: true, scope: 'worker' }],
  deviceId: ['emulator-5554', { option: true, scope: 'worker' }],
  appId: ['com.heka.wallet', { option: true, scope: 'worker' }],
  pin: ['482916', { option: true, scope: 'worker' }],
  adbPath: [
    resolve(process.env.ANDROID_HOME ?? '', 'platform-tools', 'adb'),
    { option: true, scope: 'worker' },
  ],
  emulatorSdkRoot: [process.env.ANDROID_HOME ?? '', { option: true, scope: 'worker' }],
  backend: [
    {
      identityServiceUrl: 'http://localhost:3000',
      tokenUrl: 'http://localhost:8080/realms/heka-platform/protocol/openid-connect/token',
      clientId: 'heka-e2e',
      clientSecret: '',
      devicePorts: [3000, 3001, 3003, 8080],
    },
    { option: true, scope: 'worker' },
  ],

  walletApp: [
    async ({ appiumHost, appiumPort, deviceId, appId }, use) => {
      const driver = await remote({
        hostname: appiumHost,
        port: appiumPort,
        logLevel: 'warn',
        capabilities: {
          platformName: 'Android',
          'appium:automationName': 'UiAutomator2',
          'appium:udid': deviceId,
          'appium:noReset': true,
          // Long enough for the backend calls and waits between two commands, e.g. the PIN lockout.
          'appium:newCommandTimeout': 300,
        },
      });
      try {
        await use(new WalletApp(driver, appId));
      } finally {
        await driver.deleteSession().catch(() => undefined);
      }
    },
    { scope: 'worker' },
  ],

  // The backend's ports on the device's localhost (adb reverse), where its links point. An emulator
  // restart drops the mappings; a worker sets them when it starts.
  identityService: [
    async ({ playwright, backend, adbPath, deviceId }, use) => {
      if (!backend.clientSecret) {
        throw new Error('The backend client secret is not set (E2E_CLIENT_SECRET, see playwright.config.ts).');
      }
      for (const port of backend.devicePorts) {
        await run(adbPath, ['-s', deviceId, 'reverse', `tcp:${port}`, `tcp:${port}`], {
          timeout: 30_000,
        });
      }
      const request = await playwright.request.newContext();
      try {
        await use(await IdentityService.signIn(request, backend));
      } finally {
        await request.dispose();
      }
    },
    { scope: 'worker' },
  ],

  device: [
    async ({ adbPath, deviceId, emulatorSdkRoot }, use) => {
      await use(new Device(adbPath, deviceId, emulatorSdkRoot));
    },
    { scope: 'worker' },
  ],

  // What Android reports for the installed wallet: the source of truth for the version it shows.
  installedApp: [
    async ({ adbPath, deviceId, appId }, use) => {
      const { stdout } = await run(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'package', appId], {
        timeout: 30_000,
      });
      const versionName = /versionName=(\S+)/.exec(stdout)?.[1];
      const versionCode = /versionCode=(\d+)/.exec(stdout)?.[1];
      if (!versionName || !versionCode) {
        throw new Error(`${appId} is not installed on ${deviceId}, or dumpsys shows no version.`);
      }
      await use({ versionName, versionCode });
    },
    { scope: 'worker' },
  ],

  // On a failed test, the wallet's last screen and its element tree, to see what it was looking at.
  failureArtifacts: [
    async ({ walletApp }, use, testInfo) => {
      await use();
      if (testInfo.status === testInfo.expectedStatus) {
        return;
      }
      await attachWalletState(walletApp, testInfo);
    },
    { auto: true },
  ],
});

/** Attaches the wallet's current screen and its element tree (UiAutomator XML) to the report. */
async function attachWalletState(walletApp: WalletApp, testInfo: TestInfo): Promise<void> {
  const screenshot = await walletApp.screenshot().catch(() => undefined);
  if (screenshot) {
    await testInfo.attach('wallet-screen.png', { body: screenshot, contentType: 'image/png' });
  }
  const pageSource = await walletApp.pageSource().catch(() => undefined);
  if (pageSource) {
    await testInfo.attach('wallet-page-source.xml', { body: pageSource, contentType: 'application/xml' });
  }
}

/**
 * Runs a file's shared setup (its beforeAll). A failing beforeAll gets no failureArtifacts, so this
 * attaches the wallet's screen itself before it rethrows.
 */
export async function prepareWallet(walletApp: WalletApp, setup: () => Promise<void>): Promise<void> {
  try {
    await setup();
  } catch (error) {
    await attachWalletState(walletApp, test.info());
    throw error;
  }
}

export { expect } from '@playwright/test';
