import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import type { MobileOptions } from './fixtures/mobile-fixture';

/**
 * Heka Wallet mobile tests: Playwright runs the tests, and webdriverio drives the wallet through an
 * Appium server (UiAutomator2) on the device.
 *
 * Local debug: the emulator and Appium run on the Windows host, Playwright in WSL (mirrored
 * networking, so 127.0.0.1 is the host). Each setting below can be overridden from the shell, e.g.
 *   EMULATOR_SERIAL=emulator-5556 npx playwright test -c test-mobile
 */
export default defineConfig<MobileOptions>({
  testDir: './tests',
  outputDir: resolve(__dirname, 'test-results'),
  // A fresh wallet needs over a minute to start its agent before Home appears.
  timeout: 300_000,
  expect: { timeout: 15_000 },
  // One device, one test at a time.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: resolve(__dirname, 'playwright-report') }],
    ['junit', { outputFile: resolve(__dirname, 'test-results/junit_result.xml') }],
    // On CI each spec file runs in its own job; the report job merges their blob reports.
    ...(process.env.CI
      ? [
          [
            'blob',
            {
              outputDir: resolve(__dirname, 'blob-report'),
              fileName: `report-${process.env.CI_SPEC ?? 'all'}.zip`,
            },
          ] as const,
        ]
      : []),
  ],
  use: {
    trace: 'off',
  },
  projects: [
    {
      name: 'android',
      use: {
        platform: 'android',
        appiumHost: process.env.APPIUM_HOST ?? '127.0.0.1',
        appiumPort: Number(process.env.APPIUM_PORT ?? '4723'),
        deviceId: process.env.EMULATOR_SERIAL ?? 'emulator-5554',
        appId: process.env.WALLET_APP_ID ?? 'com.heka.wallet',
        pin: process.env.WALLET_PIN ?? '482916',
        adbPath: resolve(process.env.ANDROID_HOME ?? '', 'platform-tools', 'adb'),
        // With the emulator on Windows and Playwright in WSL, set it to the Windows path, e.g.
        // C:\Users\<user>\AppData\Local\Android\Sdk
        emulatorSdkRoot: process.env.EMULATOR_SDK_ROOT ?? process.env.ANDROID_HOME ?? '',
        // The local backend of the root docker-compose.yml. The client is the dev realm's
        // heka-e2e (heka-sso-service/keycloak/README.md): its data lands in the
        // Organization_heka-e2e tenant. The default secret is the committed dev-only one.
        backend: {
          identityServiceUrl: process.env.IDENTITY_SERVICE_URL ?? 'http://localhost:3000',
          tokenUrl:
            process.env.TOKEN_URL ??
            'http://localhost:8080/realms/heka-platform/protocol/openid-connect/token',
          clientId: process.env.E2E_CLIENT_ID ?? 'heka-e2e',
          clientSecret:
            process.env.E2E_CLIENT_SECRET ?? 'dev-only-heka-e2e-secret-do-not-use-in-production',
          devicePorts: [3000, 3001, 3003, 8080],
        },
      },
    },
  ],
});
