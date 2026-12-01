import type {
  AndroidKeyCode,
  KeyInputCommand,
  ScrollInputCommand,
  SwipeGesture,
  TouchInputCommand
} from '../../../shared/mirror-types';
import type { AdbSocketClient } from './adb-socket-client';

export const ANDROID_KEYCODE_MAP: Record<AndroidKeyCode, number> = {
  HOME: 3,
  BACK: 4,
  RECENTS: 187,
  APP_SWITCH: 187,
  ENTER: 66,
  DEL: 67,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  TAB: 61,
  ESCAPE: 111,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  WAKEUP: 224
};

function escapeAdbInputText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/ /g, '%s')
    .replace(/([&|;<>()$`"'*?[\]{}!#~])/g, '\\$1');
}

/**
 * ADB-shell-backed Input & Clipboard adapter used when an active scrcpy control socket
 * is not open (for example, headless MCP agent control or screenrecord fallback).
 */
export class AdbFallbackInputAdapter {
  constructor(
    private readonly socketClient: AdbSocketClient,
    private readonly desktopClipboard?: {
      readonly readText: () => string | Promise<string>;
      readonly writeText: (text: string) => void | Promise<void>;
    }
  ) {}

  public async sendTouch(command: TouchInputCommand): Promise<void> {
    if (command.action === 'up') {
      await this.tap(command.deviceId, command.xPx, command.yPx);
    }
  }

  public async sendScroll(command: ScrollInputCommand): Promise<void> {
    const dy = Math.round(command.vScroll * 320);
    const dx = Math.round(command.hScroll * 320);
    await this.swipe({
      deviceId: command.deviceId,
      x1: command.xPx,
      y1: command.yPx,
      x2: Math.max(0, command.xPx + dx),
      y2: Math.max(0, command.yPx + dy),
      durationMs: 220
    });
  }

  public async sendKey(command: KeyInputCommand): Promise<void> {
    if (command.action === 'down') {
      await this.socketClient.execText(command.deviceId, `input keyevent ${command.keyCode}`);
    }
  }

  public async tap(deviceId: string, x: number, y: number): Promise<void> {
    await this.socketClient.execText(deviceId, `input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  public async longPress(deviceId: string, x: number, y: number, durationMs: number): Promise<void> {
    const rx = Math.round(x);
    const ry = Math.round(y);
    await this.socketClient.execText(deviceId, `input swipe ${rx} ${ry} ${rx} ${ry} ${Math.max(300, Math.round(durationMs))}`);
  }

  public async swipe(gesture: SwipeGesture): Promise<void> {
    await this.socketClient.execText(
      gesture.deviceId,
      `input swipe ${Math.round(gesture.x1)} ${Math.round(gesture.y1)} ${Math.round(gesture.x2)} ${Math.round(gesture.y2)} ${Math.max(50, Math.round(gesture.durationMs))}`
    );
  }

  public async typeText(deviceId: string, text: string, submit = false): Promise<void> {
    const hasNonAscii = /[^\x20-\x7E]/.test(text);
    if (!hasNonAscii) {
      await this.socketClient.execText(deviceId, `input text "${escapeAdbInputText(text)}"`);
    } else {
      await this.setDeviceClipboard(deviceId, text, true);
    }
    if (submit) {
      await this.pressAndroidKey(deviceId, 'ENTER');
    }
  }

  public async pressAndroidKey(deviceId: string, key: AndroidKeyCode): Promise<void> {
    const code = ANDROID_KEYCODE_MAP[key];
    await this.socketClient.execText(deviceId, `input keyevent ${code}`);
  }

  public async rotateDevice(deviceId: string): Promise<void> {
    const current = await this.socketClient.execText(deviceId, 'settings get system user_rotation');
    const next = (Number.parseInt(current.trim(), 10) + 1) % 4;
    await this.socketClient.execText(
      deviceId,
      `settings put system accelerometer_rotation 0 && settings put system user_rotation ${next}`
    );
  }

  public async expandNotifications(deviceId: string): Promise<void> {
    await this.socketClient.execText(deviceId, 'cmd statusbar expand-notifications');
  }

  public async getDesktopClipboard(): Promise<string> {
    return (await this.desktopClipboard?.readText()) ?? '';
  }

  public async setDesktopClipboard(text: string): Promise<void> {
    await this.desktopClipboard?.writeText(text);
  }

  public async setDeviceClipboard(deviceId: string, text: string, pasteImmediately = false): Promise<void> {
    const b64 = Buffer.from(text, 'utf8').toString('base64');
    await this.socketClient.execText(
      deviceId,
      `cmd clipboard set-text "$(printf '%s' '${b64}' | base64 -d)" 2>/dev/null || service call clipboard 2 i32 1 s16 "$(printf '%s' '${b64}' | base64 -d)"`
    );
    if (pasteImmediately) {
      await this.socketClient.execText(deviceId, 'input keyevent 279');
    }
  }
}

