import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const CAMERA = 'android.permission.CAMERA';
const FINGER_TOUCH_MS = 1_000;
const CAMERA_WALK_MS = 20_000;
// Where the wallet gets its DIDComm messages from: its mediator (MEDIATOR_PUBLIC_DID in .env.example).
const MEDIATOR_HOST = 'mediator.dev.paradym.id';
const ONLINE_TIMEOUT_MS = 30_000;
const WIFI_RESTARTS = 2;

/** The Android device itself, driven through adb: what the tests need outside the wallet's screens. */
export class Device {
  constructor(
    private readonly adbPath: string,
    private readonly serial: string,
    /** The Android SDK folder on the machine the emulator runs on. */
    private readonly emulatorSdkRoot: string,
  ) {}

  async shell(...command: string[]): Promise<string> {
    const { stdout } = await run(this.adbPath, ['-s', this.serial, 'shell', ...command], {
      timeout: 30_000,
    });

    return stdout.trim();
  }

  /**
   * Makes sure the device reaches the wallet's mediator on the internet. An emulator sometimes loses
   * its connection, also while it shows Wi-Fi as connected; restarting the Wi-Fi brings it back.
   */
  async ensureOnline(): Promise<void> {
    for (let restarts = 0; !(await this.isOnlineWithin(ONLINE_TIMEOUT_MS)); restarts++) {
      if (restarts === WIFI_RESTARTS) {
        throw new Error(`The device cannot reach ${MEDIATOR_HOST}, also after restarting its Wi-Fi.`);
      }
      await this.shell('svc', 'wifi', 'disable');
      await this.shell('svc', 'wifi', 'enable');
    }
  }

  private async isOnlineWithin(timeout: number): Promise<boolean> {
    const deadline = Date.now() + timeout;
    do {
      // A TCP connection, not a ping: GitHub's runners let no ping out.
      const answer = await this.shell(
        `nc -z -w 5 ${MEDIATOR_HOST} 443 < /dev/null && echo online || echo offline`,
      ).catch(() => 'offline');
      if (answer.endsWith('online')) {
        return true;
      }
      await new Promise(done => setTimeout(done, 1_000));
    } while (Date.now() < deadline);

    return false;
  }

  /** Turns the screen off, which locks the phone. */
  async lock(): Promise<void> {
    await this.shell('input', 'keyevent', 'KEYCODE_SLEEP');
  }

  /** Turns the screen on and passes a lock screen without a PIN; the app that was open shows. */
  async unlock(): Promise<void> {
    await this.shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    await this.shell('wm', 'dismiss-keyguard');
  }

  /** Protects the phone with a screen lock PIN, which fingerprints need. Fails if it has a lock. */
  async setScreenLock(pin: string): Promise<void> {
    const answer = await this.shell('locksettings', 'set-pin', pin);
    if (!answer.includes('Pin set')) {
      throw new Error(`The screen lock was not set: ${answer}`);
    }
  }

  /** Removes the screen lock; Android then also deletes the enrolled fingerprints. */
  async removeScreenLock(pin: string): Promise<void> {
    await this.shell('locksettings', 'clear', '--old', pin);
  }

  /** Opens Android's screen for adding a fingerprint; it first asks for the screen lock PIN. */
  async openFingerprintEnrolment(): Promise<void> {
    await this.shell('am', 'start', '-a', 'android.settings.FINGERPRINT_ENROLL');
  }

  /** Types on the focused field and presses Enter. */
  async typeAndEnter(typed: string): Promise<void> {
    await this.shell('input', 'text', typed);
    await this.shell('input', 'keyevent', 'KEYCODE_ENTER');
  }

  /** Touches the emulator's fingerprint sensor with this finger, then lifts it. */
  async touchFingerprintSensor(finger: number): Promise<void> {
    await this.emulatorConsole('finger', 'touch', String(finger));
    await new Promise(done => setTimeout(done, FINGER_TOUCH_MS));
    await this.emulatorConsole('finger', 'remove');
  }

  async hasCameraPermission(appId: string): Promise<boolean> {
    return (await this.shell('dumpsys', 'package', appId)).includes(`${CAMERA}: granted=true`);
  }

  async allowCamera(appId: string): Promise<void> {
    await this.shell('pm', 'grant', appId, CAMERA);
  }

  /** As if the app never asked for the camera. Android stops a running app that had it. */
  async forgetCameraPermission(appId: string): Promise<void> {
    await this.shell('pm', 'revoke', appId, CAMERA);
    await this.shell('pm', 'clear-permission-flags', appId, CAMERA, 'user-set', 'user-fixed');
    // Android's permission app can still remember the last answer, and then gives it without asking.
    await this.shell('am', 'force-stop', 'com.google.android.permissioncontroller');
  }

  /**
   * Moves the emulator's camera through its 3D room to the table, where it stays, also while no app
   * uses the camera. The emulator must run with `-camera-back virtualscene`.
   */
  async pointCameraAtTable(): Promise<void> {
    await this.playMacro('Walk_to_image_room');
    // The emulator does not tell when the walk ends.
    await new Promise(done => setTimeout(done, CAMERA_WALK_MS));
  }

  async resetCameraView(): Promise<void> {
    await this.playMacro('Reset_position');
  }

  private async playMacro(name: string): Promise<void> {
    const separator = this.emulatorSdkRoot.includes('\\') ? '\\' : '/';
    const path = [this.emulatorSdkRoot, 'emulator', 'resources', 'macros', name].join(separator);
    await this.emulatorConsole('automation', 'play', path);
  }

  /** Sends a command to the emulator's console. */
  private async emulatorConsole(...command: string[]): Promise<void> {
    const { stdout } = await run(this.adbPath, ['-s', this.serial, 'emu', ...command], {
      timeout: 30_000,
    });
    if (stdout.includes('KO')) {
      throw new Error(`The emulator refused "${command.join(' ')}": ${stdout.trim()}`);
    }
  }

  /**
   * Runs the steps with the device clock moved forward, then sets the clock right again. Needs an
   * emulator image with su (google_apis, not google_play).
   */
  async withClockForward(minutes: number, steps: () => Promise<void>): Promise<void> {
    const autoTime = await this.shell('settings', 'get', 'global', 'auto_time');
    // Otherwise Android may set the clock right in the middle of the steps.
    await this.shell('settings', 'put', 'global', 'auto_time', '0');
    const before = Number(await this.shell('date', '+%s'));
    const startedAt = Date.now();
    try {
      await this.setClock(before + minutes * 60);
      await steps();
    } finally {
      await this.setClock(before + Math.round((Date.now() - startedAt) / 1000));
      await this.shell('settings', 'put', 'global', 'auto_time', autoTime);
    }
  }

  private async setClock(epochSeconds: number): Promise<void> {
    await this.shell('su', '0', 'date', `@${epochSeconds}`);
    const now = Number(await this.shell('date', '+%s'));
    if (Math.abs(now - epochSeconds) > 10) {
      throw new Error(`The device clock was not set: it is ${now}, expected ${epochSeconds}`);
    }
  }
}
