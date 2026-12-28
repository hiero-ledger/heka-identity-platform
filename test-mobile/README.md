# Heka Wallet Mobile Tests

End-to-end tests for the [Heka Wallet](../heka-wallet) on an Android emulator. [Playwright](https://playwright.dev) runs the tests, and [webdriverio](https://webdriver.io) drives the wallet through an [Appium](https://appium.io) server. Android only.

> **Warning:** the tests clear the wallet's data on the device. Don't run them against a wallet you want to keep.

## Prerequisites

- **Node.js 22**
- **JDK 17**, to build the wallet
- **Android SDK** with the emulator and platform tools, `ANDROID_HOME` set to its folder, and its `emulator`, `platform-tools` and `cmdline-tools/latest/bin` folders in `PATH`
- **Appium 3** with the UiAutomator2 driver
- **Docker** with Compose v2, for the tests that need the backend
- **Internet access** on the computer and the emulator: DIDComm messages go through a public mediator

## Setup

Run each command from the repository root, also after a command that starts with `cd`.

### 1. Install the test dependencies

```bash
cd test-mobile && npm ci
```

### 2. Install Appium

These are the versions CI uses:

```bash
npm install -g appium@3.8.0
```

```bash
appium driver install --source=npm appium-uiautomator2-driver@8.7.0
```

### 3. Create an emulator

CI uses a Pixel 6 with Android 15 (API 35). Create the same one in Android Studio's Device Manager, or with:

```bash
sdkmanager --install emulator platform-tools "system-images;android-35;google_apis;x86_64"
```

```bash
avdmanager create avd -n heka-tests -d pixel_6 -k "system-images;android-35;google_apis;x86_64"
```

- Use a **Google APIs** image, not a Google Play one: the auto-lock tests change the device clock, which needs root.
- Keep the device language **English**: many elements are found by their English texts.
- Don't set a screen lock or fingerprint: the biometrics tests add their own and remove them afterwards.

### 4. Build the wallet

Install its dependencies ([more about building the wallet](../heka-wallet/README.md)):

```bash
cd heka-wallet && corepack enable && yarn install --immutable
```

Bundle the JavaScript into the app, so that it runs without Metro:

```bash
cd heka-wallet/app && ENVFILE=.env.example npx react-native bundle --platform android --dev false --entry-file index.js --bundle-output android/app/src/main/assets/index.android.bundle --assets-dest android/app/src/main/res
```

Build the APK:

```bash
cd heka-wallet/app/android && ENVFILE=.env.example ./gradlew assembleDebug -PreactNativeArchitectures=x86_64 -PVisionCamera_enableCodeScanner=true
```

The tests are written for the settings in `.env.example`. After a change in the wallet, run the last two commands again.

## Run the Tests

### 1. Start the backend

Not needed for `onboarding-pin`, `settings`, `auto-lock` and `biometrics`.

Create `.env` if you don't have one (this keeps an existing file):

```bash
cp -n .env.example .env
```

```bash
docker compose --profile keycloak up -d --build postgres keycloak heka-identity-service
```

The backend is ready when this command succeeds:

```bash
curl -f http://localhost:3000/health
```

### 2. Start the emulator and install the wallet

```bash
emulator -avd heka-tests -camera-back virtualscene
```

In another terminal:

```bash
adb install -r -g heka-wallet/app/android/app/build/outputs/apk/debug/app-debug.apk
```

### 3. Start Appium

Keep it running in its own terminal:

```bash
appium --port 4723
```

### 4. Run

From `test-mobile`, all tests:

```bash
npm test
```

One file:

```bash
npx playwright test tests/issuance.spec.ts
```

The tests run one at a time. The tests in a file share one wallet and can build on each other, so run a whole file rather than a single test.

### 5. See the results

Also from `test-mobile`:

```bash
npm run report
```

For a failed test, the report includes a screenshot of the wallet and its element tree.

## Test Files

| File in `tests/`           | What it covers                                                  | Backend |
| -------------------------- | --------------------------------------------------------------- | ------- |
| `onboarding-pin.spec.ts`   | First start, PIN, changing the PIN, lockout after wrong PINs    | No      |
| `settings.spec.ts`         | Settings, language, logs, developer mode                        | No      |
| `auto-lock.spec.ts`        | The wallet locks after 5 minutes without use                    | No      |
| `biometrics.spec.ts`       | Unlocking with a fingerprint                                    | No      |
| `issuance.spec.ts`         | Accepting and declining credential offers (OpenID4VCI)          | Yes     |
| `presentation.spec.ts`     | Sharing credentials with a verifier (OpenID4VP)                 | Yes     |
| `credentials.spec.ts`      | Credential list, details and removal                            | Yes     |
| `credential-texts.spec.ts` | Special characters, Unicode, empty values, long lists of fields | Yes     |
| `links.spec.ts`            | Offer links opened while the wallet is closed or locked         | Yes     |
| `notifications.spec.ts`    | Notifications on Home (DIDComm)                                 | Yes     |
| `chats.spec.ts`            | Messages and contacts (DIDComm)                                 | Yes     |
| `scan.spec.ts`             | Camera permission on the Scan tab                               | Yes     |

The comment at the top of each file says more about what it needs.

**Expected failures.** Tests marked `test.fail()` cover known bugs in the wallet or the backend. They count as passed while the bug exists and fail once it is fixed; then remove `test.fail()`. The comment in the test describes the bug.

**QR code tests.** They are commented out in `scan.spec.ts`: the emulator's camera does not point at the QR code reliably.

## Settings

The defaults in [playwright.config.ts](./playwright.config.ts) fit the setup above. Override them with environment variables:

| Variable               | Default                                                                         | Description                                          |
| ---------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `ANDROID_HOME`         | _(none, required)_                                                              | Android SDK folder; the tests use its `adb`          |
| `EMULATOR_SERIAL`      | `emulator-5554`                                                                 | Device to test on, as `adb devices` shows it         |
| `EMULATOR_SDK_ROOT`    | `ANDROID_HOME`                                                                  | Android SDK folder on the computer with the emulator; only for the QR code tests |
| `APPIUM_HOST`          | `127.0.0.1`                                                                     | Appium server                                        |
| `APPIUM_PORT`          | `4723`                                                                          | Appium port                                          |
| `WALLET_APP_ID`        | `com.heka.wallet`                                                               | Android package of the wallet                        |
| `WALLET_PIN`           | `482916`                                                                        | 6-digit PIN the tests set up                         |
| `IDENTITY_SERVICE_URL` | `http://localhost:3000`                                                         | Identity Service                                     |
| `TOKEN_URL`            | `http://localhost:8080/realms/heka-platform/protocol/openid-connect/token`       | Where the tests get their access token               |
| `E2E_CLIENT_ID`        | `heka-e2e`                                                                      | Client the tests sign in with                        |
| `E2E_CLIENT_SECRET`    | _(the committed development secret)_                                            | Secret of that client                                |

### Windows with WSL

The emulator and Appium can run on Windows while Playwright runs in WSL:

- Turn on mirrored networking for WSL (`networkingMode=mirrored` under `[wsl2]` in `%UserProfile%\.wslconfig`), so that both sides share `127.0.0.1`.
- Install the Android platform tools in WSL too, and set `ANDROID_HOME` there to the WSL folder.
- Start the emulator first, then check that `adb devices` in WSL lists it.

## CI

The [Heka Wallet mobile tests](../.github/workflows/heka-wallet-playwright.yml) workflow builds the wallet once and then runs each test file in its own job, in parallel. A run takes about 20 minutes.

It runs on pushes to the branch named in the workflow when the tests, the wallet or the workflow itself change (Markdown files don't count). A new push cancels the run in progress.

Results are on the run's page: a summary, and under **Artifacts** the full report (`playwright-report`) and the logs of each test file (`results-<file>`).

When you add a test file, add it to the `matrix` in the workflow too, or CI won't run it.

## Troubleshooting

| Problem                                              | What to do                                                                                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `The device cannot reach mediator.dev.paradym.id`    | The emulator has no internet. The tests already restarted its Wi-Fi; restart the emulator       |
| `com.heka.wallet is not installed on …`              | Install the APK, and check that `EMULATOR_SERIAL` is the right device                          |
| Connection refused on port 4723                      | Start Appium                                                                                   |
| Connection refused on port 3000 or 8080              | Start the backend and wait until it is ready                                                   |
| `The screen lock was not set`                        | The device already has a screen lock, for example after an interrupted run. Remove it in Android's settings; the biometrics tests use the PIN `1111` |
| `adb devices` hangs or lists nothing                 | Run `adb kill-server`, then `adb devices` again; if that doesn't help, restart the emulator    |
