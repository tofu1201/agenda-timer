import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Board } from '../../shared/types.ts';

type NotificationRecord = { title: string; options: NotificationOptions };
type NotificationHarness = {
  permission: NotificationPermission;
  response: NotificationPermission;
  requests: number;
  attempts: NotificationRecord[];
  sent: NotificationRecord[];
  requestError: boolean;
  constructorError: boolean;
  failDelivery: () => void;
};

declare global {
  interface Window {
    notificationHarness: NotificationHarness;
  }
}

async function mockNotifications(page: Page, options: {
  permission?: NotificationPermission;
  response?: NotificationPermission;
  enabled?: boolean;
  silent?: boolean;
  hallId?: string;
} = {}) {
  await page.addInitScript(settings => {
    const state: NotificationHarness = {
      permission: settings.permission ?? 'granted', response: settings.response ?? 'granted',
      requests: 0, attempts: [], sent: [], requestError: false, constructorError: false,
      failDelivery: () => {},
    };
    window.notificationHarness = state;
    class FakeNotification {
      static get permission() { return state.permission; }
      static async requestPermission() {
        state.requests++;
        if (state.requestError) throw new Error('permission unavailable');
        state.permission = state.response;
        return state.permission;
      }
      onclick: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(title: string, notificationOptions: NotificationOptions) {
        state.attempts.push({ title, options: notificationOptions });
        if (state.constructorError) throw new Error('notification unavailable');
        state.sent.push({ title, options: notificationOptions });
        state.failDelivery = () => this.onerror?.();
      }
      close() {}
    }
    if (settings.silent !== false) Object.defineProperty(FakeNotification.prototype, 'silent', { value: true });
    Object.defineProperty(window, 'Notification', { value: FakeNotification, configurable: true });
    Object.defineProperty(document, 'hasFocus', { value: () => true });
    localStorage.setItem('agendaTimer.web.v1.notifications', JSON.stringify(settings.enabled ?? false));
    if (settings.hallId) sessionStorage.setItem('agendaTimer.web.v1.board', JSON.stringify({ code: 'event', hallId: settings.hallId }));
  }, options);
}

async function freezeClock(page: Page) {
  await page.clock.install({ time: new Date('2026-12-13T11:59:59+08:00') });
  await page.clock.pauseAt(new Date('2026-12-13T12:00:00+08:00'));
}

async function notificationState(page: Page) {
  return page.evaluate(() => window.notificationHarness);
}

async function openSoloNotifications(page: Page) {
  await page.goto('./?solo=1');
  await page.locator('.notification-menu > summary').click();
}

test('focused hall sends silent reminders while reminder previews stay in the page', async ({ page }) => {
  await mockNotifications(page, { enabled: true });
  await freezeClock(page);
  await openSoloNotifications(page);
  expect(await page.evaluate(() => document.hasFocus())).toBe(true);
  await expect(page.getByRole('button', { name: '關閉靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.notification-menu > summary').click();
  await page.getByText('試看提醒', { exact: true }).click();
  await page.getByRole('button', { name: '剩下 5 分鐘', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('這是試看畫面');
  expect((await notificationState(page)).sent).toEqual([]);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.clock.fastForward(1800000);
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  const state = await notificationState(page);
  expect(state.requests).toBe(0);
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0].title).toBe('我的議程廳 · 剩下 5 分鐘');
  expect(state.sent[0].options.silent).toBe(true);
});

test('test notification asks permission only after a click and preserves timing and notification preference', async ({ page }) => {
  await mockNotifications(page, { permission: 'default' });
  await freezeClock(page);
  await openSoloNotifications(page);
  expect((await notificationState(page)).requests).toBe(0);
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  const timerBefore = await page.evaluate(() => sessionStorage.getItem('agendaTimer.web.v1.timer'));
  await page.getByRole('button', { name: '測試通知', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已送出靜音測試通知');
  const state = await notificationState(page);
  expect(state.requests).toBe(1);
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0].title).toBe('我的議程廳 · 靜音測試通知');
  expect(state.sent[0].options.silent).toBe(true);
  expect(await page.evaluate(() => sessionStorage.getItem('agendaTimer.web.v1.timer'))).toBe(timerBefore);
  expect(await page.evaluate(() => localStorage.getItem('agendaTimer.web.v1.notifications'))).toBe('false');
  await expect(page.getByRole('button', { name: '啟用靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
});

test('enabling notifications reports denied permission and keeps them disabled', async ({ page }) => {
  await mockNotifications(page, { permission: 'default', response: 'denied' });
  await openSoloNotifications(page);
  expect((await notificationState(page)).requests).toBe(0);
  await page.getByRole('button', { name: '啟用靜音桌面通知', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('桌面通知權限已封鎖');
  await expect(page.getByRole('button', { name: '啟用靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'false');
  const state = await notificationState(page);
  expect(state.requests).toBe(1);
  expect(state.sent).toEqual([]);
});

test('notification toggle requests permission on click and persists the user choice', async ({ page }) => {
  await mockNotifications(page, { permission: 'default' });
  await freezeClock(page);
  await openSoloNotifications(page);
  expect((await notificationState(page)).requests).toBe(0);
  await page.getByRole('button', { name: '啟用靜音桌面通知', exact: true }).click();
  await expect(page.getByRole('button', { name: '關閉靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('agendaTimer.web.v1.notifications'))).toBe('true');
  expect((await notificationState(page)).requests).toBe(1);
  await page.getByRole('button', { name: '關閉靜音桌面通知', exact: true }).click();
  await expect(page.getByRole('button', { name: '啟用靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => localStorage.getItem('agendaTimer.web.v1.notifications'))).toBe('false');
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.clock.fastForward(1800000);
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  expect((await notificationState(page)).sent).toEqual([]);
});

test('revoked permission makes a saved enabled preference visibly inactive without requesting permission', async ({ page }) => {
  await mockNotifications(page, { enabled: true });
  await freezeClock(page);
  await openSoloNotifications(page);
  await expect(page.getByRole('button', { name: '關閉靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => { window.notificationHarness.permission = 'denied'; });
  await page.clock.fastForward(250);
  await expect(page.getByRole('button', { name: '啟用靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.clock.fastForward(1800000);
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  const state = await notificationState(page);
  expect(state.requests).toBe(0);
  expect(state.sent).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('agendaTimer.web.v1.notifications'))).toBe('true');
});

test('unsupported silent notifications show feedback without falling back to audible notifications', async ({ page }) => {
  await mockNotifications(page, { silent: false, permission: 'default' });
  await openSoloNotifications(page);
  await page.getByRole('button', { name: '測試通知', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('不支援靜音桌面通知');
  const state = await notificationState(page);
  expect(state.requests).toBe(0);
  expect(state.attempts).toEqual([]);
});

test('permission errors show feedback without changing notification preference', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockNotifications(page, { permission: 'default' });
  await openSoloNotifications(page);
  await page.evaluate(() => { window.notificationHarness.requestError = true; });
  await page.getByRole('button', { name: '測試通知', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('無法取得桌面通知權限');
  await expect(page.getByRole('button', { name: '啟用靜音桌面通知', exact: true })).toHaveAttribute('aria-pressed', 'false');
  expect((await notificationState(page)).sent).toEqual([]);
  expect(errors).toEqual([]);
});

test('notification delivery errors retain the central reminder and silent option', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockNotifications(page, { enabled: true });
  await freezeClock(page);
  await openSoloNotifications(page);
  await page.evaluate(() => { window.notificationHarness.constructorError = true; });
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.clock.fastForward(1800000);
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  await expect(page.getByRole('status')).toContainText('桌面通知未能送出');
  const state = await notificationState(page);
  expect(state.attempts).toHaveLength(1);
  expect(state.attempts[0].options.silent).toBe(true);
  expect(state.sent).toEqual([]);
  expect(errors).toEqual([]);
});

test('notification delivery error events show feedback', async ({ page }) => {
  await mockNotifications(page);
  await openSoloNotifications(page);
  await page.getByRole('button', { name: '測試通知', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已送出靜音測試通知');
  await page.evaluate(() => window.notificationHarness.failDelivery());
  await expect(page.getByRole('status')).toContainText('桌面通知未能送出');
  expect((await notificationState(page)).sent[0].options.silent).toBe(true);
});

test('observing other halls sends notifications only for the selected hall and issues no commands', async ({ page, context }) => {
  const now = Date.parse('2026-12-13T12:00:00+08:00');
  const board: Board = {
    code: 'event', name: '本次活動', createdAt: now, lastActivity: now,
    halls: ['current', 'other'].map((id, index) => ({
      id, name: `第${index + 1}廳`, revision: 0,
      timer: {
        config: { title: `第${index + 1}廳議程`, totalMinutes: 40, qaMinutes: 5 }, status: 'running',
        elapsedMs: 0, startedAt: now - index * 60000, sessionStartedAt: now - index * 60000,
        delayed: false, generation: `${id}-session`, delivered: [],
      },
    })),
  };
  const commands: unknown[] = [];
  await mockNotifications(page, { enabled: true, hallId: 'current' });
  await freezeClock(page);
  await context.routeWebSocket('**/api/event/connect', socket => {
    socket.onMessage(raw => {
      if (raw === 'ping') { socket.send('pong'); return; }
      const message = JSON.parse(String(raw));
      if (message.type === 'sync') socket.send(JSON.stringify({ type: 'clock', clientTime: message.clientTime, serverNow: message.clientTime }));
      else commands.push(message);
    });
    socket.send(JSON.stringify({ type: 'state', board, serverNow: now, peers: 1 }));
  });
  await page.goto('./');
  await expect(page.getByRole('region', { name: '第1廳計時器', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('link', { name: '各廳狀態', exact: true }).click();
  await page.clock.fastForward(1740000);
  expect((await notificationState(page)).sent).toEqual([]);
  await expect(page.locator('.reminder')).toHaveCount(0);
  await page.clock.fastForward(60000);
  await expect(page.getByRole('dialog')).toContainText('第1廳');
  const state = await notificationState(page);
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0].title).toBe('第1廳 · 剩下 5 分鐘');
  expect(state.sent[0].options.silent).toBe(true);
  expect(commands).toEqual([]);
});
