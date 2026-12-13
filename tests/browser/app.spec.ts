import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { unzipSync, strFromU8 } from 'fflate';
import fs from 'node:fs/promises';
import type { Board, DailyReport } from '../../shared/types.ts';

async function navigate(page: Page, name: '本廳計時' | '各廳狀態' | '當日報表') {
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('link', { name, exact: true }).click();
}

async function enterHall(page: Page, number: string) {
  const dialog = page.getByRole('dialog', { name: '選擇議程廳', exact: true });
  await expect(dialog).toBeVisible();
  const existing = dialog.getByRole('button', { name: `第${Number(number)}廳`, exact: true });
  if (await existing.count()) await existing.click();
  else {
    await dialog.getByRole('button', { name: /^建立議程廳/ }).click();
    await dialog.getByRole('textbox', { name: '議程廳號碼' }).fill(number);
    await dialog.getByRole('button', { name: '建立並進入', exact: true }).click();
  }
  await expect(dialog).not.toBeVisible();
}

function taipeiTime(at: string, seconds = true) {
  return new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: false }).format(new Date(at));
}

test('manual timing, all reminder boundaries, pause and exports', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.clock.install({ time: new Date('2026-12-13T09:59:59+08:00') });
  await page.clock.pauseAt(new Date('2026-12-13T10:00:00+08:00'));
  await page.goto('./?solo=1');
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await expect(page.locator('.session-start')).toContainText('尚未開始');
  await expect(page.getByRole('button', { name: '開始議程', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '延後', exact: true }).click();
  await expect(page.locator('.timer-card .status-pill')).toContainText('已延後');
  await expect(page.locator('.session-start')).toContainText('尚未開始');
  await page.clock.fastForward(60000);
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await expect(page.locator('.session-start time')).toHaveCount(0);
  await page.getByRole('button', { name: '取消延後', exact: true }).click();
  await expect(page.getByRole('button', { name: '延後', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '延後', exact: true }).click();
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  const started = page.locator('.session-start time');
  await expect(started).toHaveText('10:01:00');
  await expect(started).toHaveAttribute('datetime', '2026-12-13T02:01:00.000Z');
  await expect(page.locator('.timer-card .status-pill')).not.toContainText('已延後');
  await expect(page.getByRole('button', { name: '取消延後', exact: true })).toHaveCount(0);
  await page.clock.fastForward(1800000);
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  await page.getByRole('button', { name: '已舉牌，繼續計時' }).click();
  await page.clock.fastForward(180000);
  await expect(page.getByRole('dialog')).toContainText('剩下 2 分鐘');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '暫停／休息', exact: true }).click();
  const paused = await page.getByRole('timer').innerText();
  await page.clock.fastForward(600000); await expect(page.getByRole('timer')).toHaveText(paused);
  await expect(started).toHaveText('10:01:00');
  await page.getByRole('button', { name: '繼續計時', exact: true }).click();
  await expect(started).toHaveAttribute('datetime', '2026-12-13T02:01:00.000Z');
  await page.clock.fastForward(120000);
  await expect(page.getByRole('dialog')).toContainText('時間到');
  await expect(page.getByRole('timer')).toHaveText('05:00');
  await page.screenshot({ path: info.outputPath('reminder.png') });
  const rect = await page.getByRole('dialog').boundingBox(); const size = page.viewportSize()!;
  expect(Math.abs(rect!.x + rect!.width / 2 - size.width / 2)).toBeLessThan(2);
  expect(Math.abs(rect!.y + rect!.height / 2 - size.height / 2)).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await page.clock.fastForward(300000); await expect(page.locator('.reminder h3')).toHaveText('預定時間到');
  await page.getByRole('button', { name: '還在進行', exact: true }).click();
  await expect(page.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
  await page.clock.fastForward(120000);
  await expect(page.getByRole('timer')).toHaveText('+02:00');
  await expect(page.locator('.phase-label')).toHaveText('超時進行中');
  await expect(page.locator('.reminder')).toHaveCount(0);
  await expect(started).toHaveText('10:01:00');
  await page.getByRole('button', { name: '結束議程', exact: true }).click();
  await expect(page.locator('.timer-card .status-pill')).toHaveText('已結束');
  await expect(page.locator('.phase-label')).toHaveText('本場議程已結束');
  const finalTime = await page.getByRole('timer').innerText();
  await page.clock.fastForward(60000);
  await expect(page.getByRole('timer')).toHaveText(finalTime);
  await navigate(page, '當日報表');
  await expect(page).toHaveURL(/#reports$/);
  await expect(page.getByRole('timer')).toHaveCount(0);
  for (const format of ['Excel', 'PNG 圖片', 'HTML 網頁']) {
    await page.getByText(format, { exact: true }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '下載報表' }).click();
    const download = await downloadPromise; const file = info.outputPath(download.suggestedFilename()); await download.saveAs(file);
    const bytes = await fs.readFile(file);
    if (format === 'Excel') {
      const files = unzipSync(bytes); expect(Object.keys(files)).toContain('xl/worksheets/sheet3.xml');
      expect(strFromU8(files['xl/worksheets/sheet3.xml'])).toContain('剩下 5 分鐘');
      expect(strFromU8(files['xl/worksheets/sheet2.xml'])).toContain('超時結束');
      expect(strFromU8(files['xl/worksheets/sheet2.xml'])).toContain('10:53:00');
      expect(strFromU8(files['xl/worksheets/sheet2.xml'])).toContain('42:00');
      expect(strFromU8(files['xl/worksheets/sheet2.xml'])).toContain('超時時長');
      expect(strFromU8(files['xl/worksheets/sheet2.xml'])).toContain('02:00');
      expect(strFromU8(files['xl/worksheets/sheet3.xml'])).toContain('結束議程');
    } else if (format === 'PNG 圖片') expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    else {
      expect(bytes.toString()).toContain('操作與提醒紀錄'); expect(bytes.toString()).toContain('繼續計時');
      expect(bytes.toString()).toContain('預定時間到'); expect(bytes.toString()).toContain('10:53:00');
      expect(bytes.toString()).toContain('42:00');
      expect(bytes.toString()).toContain('超時結束'); expect(bytes.toString()).toContain('結束議程');
    }
  }
  expect(errors).toEqual([]);
});

test('reminder clock times follow the running timer across delay, navigation, refresh and pause', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T11:58:59+08:00') });
  await page.clock.pauseAt(new Date('2026-12-13T11:59:00+08:00'));
  await page.goto('./?solo=1');
  const reminderTimes = page.locator('.milestone-grid article time');
  const reminderMessages = page.locator('.milestone-grid span.milestone-clock');
  const qaTime = page.locator('.qa-note time');
  const started = page.locator('.session-start time');
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await expect(reminderMessages).toHaveText(['開始後顯示', '開始後顯示', '開始後顯示']);
  await expect(page.locator('.milestones time')).toHaveCount(0);
  await page.getByRole('button', { name: '延後', exact: true }).click();
  await page.clock.fastForward(60000);
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await expect(reminderMessages).toHaveText(['開始後顯示', '開始後顯示', '開始後顯示']);
  await expect(page.locator('.milestones time')).toHaveCount(0);
  await expect(started).toHaveCount(0);
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await expect(started).toHaveText('12:00:00');
  await expect(started).toHaveAttribute('datetime', '2026-12-13T04:00:00.000Z');
  await expect(reminderTimes).toHaveText(['12:30', '12:33', '12:35']);
  await expect(page.getByLabel('剩下 5 分鐘提醒時刻', { exact: true })).toHaveAttribute('datetime', '2026-12-13T04:30:00.000Z');
  await expect(page.getByLabel('剩下 2 分鐘提醒時刻', { exact: true })).toHaveAttribute('datetime', '2026-12-13T04:33:00.000Z');
  await expect(page.getByLabel('時間到提醒時刻', { exact: true })).toHaveAttribute('datetime', '2026-12-13T04:35:00.000Z');
  await expect(qaTime).toHaveText('12:40');
  await expect(qaTime).toHaveAttribute('datetime', '2026-12-13T04:40:00.000Z');
  await page.clock.fastForward(300000);
  await expect(page.getByRole('timer')).toHaveText('30:00');
  await navigate(page, '各廳狀態');
  await page.clock.fastForward(60000);
  await navigate(page, '當日報表');
  await page.clock.fastForward(60000);
  await navigate(page, '本廳計時');
  await expect(page.getByRole('timer')).toHaveText('28:00');
  await expect(reminderTimes).toHaveText(['12:30', '12:33', '12:35']);
  await expect(qaTime).toHaveText('12:40');
  await expect(started).toHaveAttribute('datetime', '2026-12-13T04:00:00.000Z');
  await page.reload();
  await page.clock.fastForward(60000);
  await expect(page.getByRole('timer')).toHaveText('27:00');
  await expect(reminderTimes).toHaveText(['12:30', '12:33', '12:35']);
  await expect(qaTime).toHaveText('12:40');
  await expect(started).toHaveAttribute('datetime', '2026-12-13T04:00:00.000Z');
  await page.getByRole('button', { name: '暫停／休息', exact: true }).click();
  await expect(reminderMessages).toHaveText(['續計後更新', '續計後更新', '續計後更新']);
  await expect(page.locator('.milestones time')).toHaveCount(0);
  await expect(page.locator('.qa-note')).toContainText('續計後更新');
  await page.clock.fastForward(120000);
  await expect(page.getByRole('timer')).toHaveText('27:00');
  await expect(started).toHaveText('12:00:00');
  await page.getByRole('button', { name: '繼續計時', exact: true }).click();
  await expect(reminderTimes).toHaveText(['12:32', '12:35', '12:37']);
  await expect(qaTime).toHaveText('12:42');
  await expect(started).toHaveAttribute('datetime', '2026-12-13T04:00:00.000Z');
  await page.clock.fastForward(1320000);
  await expect(page.getByRole('timer')).toHaveText('05:00');
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  await expect(page.locator('.milestone-grid article').first()).toContainText('已提醒');
});

test('hall cards show another hall reminder clocks without changing its timer', async ({ page, context }) => {
  const startedAt = Date.parse('2026-12-13T12:00:00+08:00');
  let now = startedAt + 300000;
  const board: Board = { code: 'event', name: '本次活動', createdAt: startedAt, lastActivity: startedAt, halls: [{
    id: 'hall-one', name: '第1廳', revision: 0,
    timer: { config: { title: '第一廳議程', totalMinutes: 40, qaMinutes: 5 }, status: 'running',
      elapsedMs: 0, startedAt, sessionStartedAt: startedAt, delayed: false, generation: 'first-session', delivered: [] },
  }, {
    id: 'hall-two', name: '第2廳', revision: 0,
    timer: { config: { title: '第二廳議程', totalMinutes: 40, qaMinutes: 5 }, status: 'idle',
      elapsedMs: 0, startedAt: null, sessionStartedAt: null, delayed: false, generation: 'second-session', delivered: [] },
  }] };
  const commands: unknown[] = [];
  let publish = () => {};
  let storeModuleUrl = '';
  page.on('request', request => { if (new URL(request.url()).pathname === '/src/store.ts') storeModuleUrl = request.url(); });
  await page.clock.setFixedTime(now);
  await context.routeWebSocket('**/api/event/connect', socket => {
    publish = () => socket.send(JSON.stringify({ type: 'state', board, serverNow: now, peers: 1 }));
    socket.onMessage(raw => {
      if (raw === 'ping') { socket.send('pong'); return; }
      const message = JSON.parse(String(raw));
      if (message.type === 'sync') socket.send(JSON.stringify({ type: 'clock', clientTime: message.clientTime, serverNow: message.clientTime }));
      else commands.push(message);
    });
    publish();
  });
  const timerState = () => page.evaluate(async moduleUrl => {
    const { store } = await import(moduleUrl);
    return store.halls.find((hall: { id: string }) => hall.id === 'hall-one').timer;
  }, storeModuleUrl);
  const running = structuredClone(board.halls[0].timer);
  await page.goto('./');
  await enterHall(page, '2');
  await expect(page.getByRole('region', { name: '第2廳計時器', exact: true })).toBeVisible();
  await navigate(page, '各廳狀態');
  const observedHall = page.locator('.hall-card', { hasText: '第1廳' });
  const schedule = observedHall.locator('.hall-schedule');
  const reminderTimes = observedHall.locator('.hall-schedule time, .hall-deadline time');
  await expect(page.locator('.hall-card .hall-schedule')).toHaveCount(2);
  await expect(page.locator('.hall-card.current')).toContainText('第2廳');
  await expect(schedule.locator('dt')).toHaveText(['剩 5 分鐘', '剩 2 分鐘', '講者截止']);
  await expect(observedHall.locator('.hall-start time')).toHaveAttribute('datetime', '2026-12-13T04:00:00.000Z');
  await expect(reminderTimes).toHaveText(['12:30', '12:33', '12:35', '12:40']);
  for (const [label, at] of [
    ['剩下 5 分鐘提醒時刻', '2026-12-13T04:30:00.000Z'],
    ['剩下 2 分鐘提醒時刻', '2026-12-13T04:33:00.000Z'],
    ['時間到提醒時刻', '2026-12-13T04:35:00.000Z'],
    ['全場預定截止時刻', '2026-12-13T04:40:00.000Z'],
  ]) await expect(observedHall.getByLabel(`第1廳${label}`, { exact: true })).toHaveAttribute('datetime', at);
  expect(await timerState()).toEqual(running);
  now += 60000;
  await page.clock.setFixedTime(now);
  await expect(observedHall.locator('.hall-bottom')).toContainText('29:00');
  await navigate(page, '當日報表');
  now += 120000;
  await page.clock.setFixedTime(now);
  await navigate(page, '本廳計時');
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await navigate(page, '各廳狀態');
  await expect(observedHall.locator('.hall-bottom')).toContainText('27:00');
  await expect(reminderTimes).toHaveText(['12:30', '12:33', '12:35', '12:40']);
  expect(await timerState()).toEqual(running);
  board.halls[0].revision += 1;
  board.halls[0].timer = { ...running, status: 'paused', elapsedMs: 480000, startedAt: null };
  publish();
  await expect(reminderTimes).toHaveCount(0);
  await expect(observedHall.getByText('續計後更新', { exact: true })).toHaveCount(4);
  now += 120000;
  await page.clock.setFixedTime(now);
  await expect(observedHall.locator('.hall-bottom')).toContainText('已暫停 · 27:00');
  expect(await timerState()).toEqual(board.halls[0].timer);
  board.halls[0].revision += 1;
  board.halls[0].timer = { ...board.halls[0].timer, status: 'running', startedAt: now };
  publish();
  await expect(reminderTimes).toHaveText(['12:32', '12:35', '12:37', '12:42']);
  await expect(observedHall.locator('.hall-start time')).toHaveAttribute('datetime', '2026-12-13T04:00:00.000Z');
  expect(await timerState()).toEqual(board.halls[0].timer);
  await expect(page.locator('.reminder')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(reminderTimes).toHaveText(['12:32', '12:35', '12:37', '12:42']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await timerState()).toEqual(board.halls[0].timer);
  expect(commands).toEqual([]);
});

test('settings use a modal, preview does not start timing, and refresh preserves the start time', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-13T10:00:00+08:00'));
  await page.goto('./?solo=1');
  await expect(page.getByRole('textbox', { name: '議程名稱' })).toHaveCount(0);
  await page.getByRole('button', { name: '本廳設定', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '本廳設定', exact: true });
  await expect(settings).toBeVisible();
  await settings.getByRole('textbox', { name: '議程名稱' }).fill('刷新後保留的議程');
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await expect(settings).not.toBeVisible();
  await expect(page.getByRole('heading', { name: '刷新後保留的議程', exact: true })).toBeVisible();
  await page.getByText('試看提醒', { exact: true }).click();
  await page.getByRole('button', { name: '剩下 5 分鐘', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('這是試看畫面'); await page.keyboard.press('Escape');
  await expect(page.locator('.session-start')).toContainText('尚未開始');
  await expect(page.getByRole('button', { name: '開始議程', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await expect(page.locator('.session-start time')).toHaveText('10:00:00');
  await page.reload(); await expect(page.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
  await expect(page.locator('.session-start time')).toHaveAttribute('datetime', '2026-12-13T02:00:00.000Z');
  await page.getByRole('button', { name: '本廳設定', exact: true }).click();
  await expect(settings.getByRole('textbox', { name: '議程名稱' })).toBeDisabled();
  await settings.getByRole('button', { name: '完成', exact: true }).click();
});

test('a no-QA deadline reminder keeps counting and ends only through its finish button', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-13T09:59:59+08:00') });
  await page.clock.pauseAt(new Date('2026-12-13T10:00:00+08:00'));
  await page.goto('./?solo=1');
  await page.getByRole('button', { name: '本廳設定', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '本廳設定', exact: true });
  await settings.getByRole('spinbutton', { name: 'Q&A（分鐘）' }).fill('0');
  await settings.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.clock.fastForward(2400000);
  await expect(page.locator('.reminder h3')).toHaveText('時間到');
  await expect(page.getByRole('dialog').getByRole('button', { name: '還在進行', exact: true })).toBeVisible();
  await page.clock.fastForward(120000);
  await expect(page.getByRole('timer')).toHaveText('+02:00');
  await page.getByRole('dialog').getByRole('button', { name: '結束議程', exact: true }).click();
  await expect(page.locator('.reminder')).toHaveCount(0);
  await expect(page.locator('.timer-card .status-pill')).toHaveText('已結束');
  await expect(page.getByRole('button', { name: '準備下一場', exact: true })).toBeVisible();
  const finalTime = await page.getByRole('timer').innerText();
  await page.clock.fastForward(60000);
  await expect(page.getByRole('timer')).toHaveText(finalTime);
  await expect(page.locator('.reminder')).toHaveCount(0);
});

test('three pages navigate on mobile without horizontal overflow', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('./?solo=1');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole('button', { name: '開始議程', exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('mobile.png'), fullPage: true });
  const nav = page.getByRole('navigation', { name: '主要導覽' });
  await expect(nav.getByRole('link')).toHaveCount(3);
  await navigate(page, '各廳狀態');
  await expect(page).toHaveURL(/#halls$/);
  await expect(page.getByRole('timer')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '各廳狀態', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await navigate(page, '當日報表');
  await expect(page).toHaveURL(/#reports$/);
  await page.getByRole('button', { name: '下載報表' }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: '下載報表' })).toBeInViewport();
  await expect(page.locator('.hall-board')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.reload();
  await expect(page.getByRole('button', { name: '下載報表' })).toBeVisible();
  await navigate(page, '本廳計時');
  await expect(page).toHaveURL(/#timer$/);
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await expect(page.getByRole('button', { name: '下載報表' })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/#reports$/);
  await expect(page.getByRole('button', { name: '下載報表' })).toBeVisible();
});

test('activity entry shows hall cards before opening the create form', async ({ page }, info) => {
  await page.goto('./');
  const dialog = page.getByRole('dialog', { name: '選擇議程廳', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: '議程廳號碼' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /^建立議程廳/ })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: info.outputPath('activity-entry.png') });
  await dialog.getByRole('button', { name: /^建立議程廳/ }).click();
  await expect(dialog.getByRole('textbox', { name: '議程廳號碼' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '建立並進入', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '連線多廳看板' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '建立看板' })).toHaveCount(0);
});

test('two halls share activity status while controls and original start times remain independent', async ({ browser, request }, info) => {
  const api = process.env.SYNC_URL || 'http://127.0.0.1:8787';
  const numberA = String(100 + Math.floor(Math.random() * 700)), numberB = String(Number(numberA) + 1);
  const nameA = `第${numberA}廳`, nameB = `第${numberB}廳`;
  const ca = await browser.newContext(), cb = await browser.newContext(), cc = await browser.newContext();
  const a = await ca.newPage(), b = await cb.newPage();
  try {
    await Promise.all([a.goto('./'), b.goto('./')]);
    await enterHall(a, numberA); await enterHall(b, numberB);
    await expect(a.getByRole('region', { name: `${nameA}計時器`, exact: true })).toBeVisible();
    await expect(b.getByRole('region', { name: `${nameB}計時器`, exact: true })).toBeVisible();
    await expect(a.locator('.session-start')).toContainText('尚未開始');
    await navigate(a, '各廳狀態');
    await expect(a.locator('.hall-card', { hasText: nameB })).toContainText('休息中');
    await expect(a.locator('.hall-card', { hasText: nameB }).locator('.hall-start')).toContainText('尚未開始');
    await navigate(a, '本廳計時');
    await navigate(b, '各廳狀態');
    await a.getByRole('button', { name: '延後', exact: true }).click();
    await expect(b.locator('.hall-card', { hasText: nameA })).toContainText('已延後');
    await expect(b.locator('.hall-card', { hasText: nameA }).locator('.hall-start time')).toHaveCount(0);
    await navigate(b, '本廳計時');
    await Promise.all([a.getByRole('button', { name: '開始議程', exact: true }).click(), b.getByRole('button', { name: '開始議程', exact: true }).click()]);
    const startedA = a.locator('.session-start time'), startedB = b.locator('.session-start time');
    await expect(startedA).toHaveAttribute('datetime', /T.*Z$/);
    await expect(startedB).toHaveAttribute('datetime', /T.*Z$/);
    const atA = (await startedA.getAttribute('datetime'))!, atB = (await startedB.getAttribute('datetime'))!;
    await expect(startedA).toHaveText(taipeiTime(atA));
    await expect(startedB).toHaveText(taipeiTime(atB));
    await navigate(a, '各廳狀態'); await navigate(b, '各廳狀態');
    await expect(a.locator('.hall-card', { hasText: nameB })).toContainText('計時中');
    await expect(b.locator('.hall-card', { hasText: nameA })).toContainText('計時中');
    await expect(b.locator('.hall-card', { hasText: nameA })).not.toContainText('已延後');
    await expect(b.locator('.hall-card', { hasText: nameA }).locator('.hall-start time')).toHaveText(taipeiTime(atA, false));
    await expect(a.locator('.hall-card', { hasText: nameB }).locator('.hall-start time')).toHaveText(taipeiTime(atB, false));
    await navigate(a, '本廳計時');
    await a.getByRole('button', { name: '暫停／休息', exact: true }).click();
    await expect(b.locator('.hall-card', { hasText: nameA })).toContainText('休息中');
    await expect(startedA).toHaveAttribute('datetime', atA);
    await a.getByRole('button', { name: '繼續計時', exact: true }).click();
    await expect(a.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
    await expect(startedA).toHaveAttribute('datetime', atA);
    await navigate(b, '本廳計時');
    await expect(b.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
    await a.getByRole('button', { name: '重設', exact: true }).click(); await a.getByRole('button', { name: '重設本廳' }).click();
    await expect(a.getByRole('button', { name: '開始議程', exact: true })).toBeVisible();
    await expect(a.locator('.session-start')).toContainText('尚未開始');
    await expect(b.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now());
    const report = await request.get(`${api}/api/event/report?day=${day}`);
    expect(report.ok()).toBe(true);
    const data = await report.json() as DailyReport;
    expect(data.sessions.find(s => s.hallName === nameA)?.status).toBe('reset');
    expect(data.sessions.find(s => s.hallName === nameB)?.status).toBe('running');
    await b.reload(); await expect(b.getByRole('region', { name: `${nameB}計時器`, exact: true })).toBeVisible();
    await expect(startedB).toHaveAttribute('datetime', atB);
    await cb.setOffline(true);
    await expect(b.getByText('正在重新連線。倒數持續顯示，恢復連線後即可操作。')).toBeVisible();
    await navigate(b, '各廳狀態');
    await a.getByRole('button', { name: '開始議程', exact: true }).click(); await cb.setOffline(false);
    await expect(b.locator('.hall-card', { hasText: nameA })).toContainText('計時中');
    const count = await b.locator('.hall-card').count();
    const c = await cc.newPage(); await c.goto('./');
    const selection = c.getByRole('dialog', { name: '選擇議程廳', exact: true });
    await expect(selection.getByRole('textbox', { name: '議程廳號碼' })).toHaveCount(0);
    await selection.getByRole('button', { name: nameA, exact: true }).click();
    await expect(c.getByRole('region', { name: `${nameA}計時器`, exact: true })).toBeVisible();
    await expect(c.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
    await expect(c.locator('.session-start time')).toHaveAttribute('datetime', (await startedA.getAttribute('datetime'))!);
    await navigate(c, '各廳狀態');
    await expect(c.locator('.hall-card')).toHaveCount(count);
    await c.getByRole('button', { name: '切換議程廳', exact: true }).click();
    await expect(selection.getByRole('textbox', { name: '議程廳號碼' })).toHaveCount(0);
    await selection.getByRole('button', { name: nameB, exact: true }).click();
    await navigate(c, '本廳計時');
    await expect(c.getByRole('region', { name: `${nameB}計時器`, exact: true })).toBeVisible();
    await expect(c.locator('.session-start time')).toHaveAttribute('datetime', atB);
    await b.screenshot({ path: info.outputPath('shared-activity.png'), fullPage: true });
  } finally {
    await Promise.all([ca.close(), cb.close(), cc.close()]);
  }
});

for (const qaMinutes of [0, 5]) {
  test(`server deadline before browser tick allows continued overtime and manual finish with ${qaMinutes} minutes QA`, async ({ page, context }) => {
    const now = Date.parse('2026-12-13T10:00:00+08:00');
    const totalMinutes = qaMinutes === 0 ? 30 : 40;
    const totalMs = totalMinutes * 60_000;
    const before = qaMinutes === 0 ? ['fiveMinutes', 'twoMinutes'] : ['fiveMinutes', 'twoMinutes', 'timeUp'];
    let phase: 'before' | 'due' | 'overtime' | 'finished' = 'before';
    let finishRequests = 0;
    const emitters: (() => void)[] = [];
    const publish = (next: 'before' | 'due' | 'overtime' | 'finished') => { phase = next; for (const send of emitters) send(); };
    await page.clock.setFixedTime(now);
    await context.routeWebSocket('**/api/event/connect', socket => {
      const send = () => {
        const crossed = phase !== 'before', finished = phase === 'finished';
        socket.send(JSON.stringify({
          type: 'state', serverNow: now, peers: emitters.length,
          board: { code: 'event', name: '本次活動', createdAt: now, lastActivity: now, halls: [{
            id: 'hall-one', name: '第1廳', revision: finished ? 1 : 0,
            timer: { config: { title: '測試議程', totalMinutes, qaMinutes }, status: finished ? 'finished' : 'running',
              elapsedMs: phase === 'overtime' || finished ? totalMs + 120000 : crossed ? totalMs : 0,
              startedAt: finished ? null : crossed ? now : now - totalMs + 100,
              sessionStartedAt: now - totalMs + 100, delayed: false,
              generation: 'final-reminder', delivered: crossed ? ['fiveMinutes', 'twoMinutes', 'timeUp', 'sessionEnd'] : before },
          }, {
            id: 'hall-two', name: '第2廳', revision: 0,
            timer: { config: { title: '另一廳議程', totalMinutes: 40, qaMinutes: 5 }, status: 'idle',
              elapsedMs: 0, startedAt: null, sessionStartedAt: null, delayed: false,
              generation: 'other-hall', delivered: [] },
          }] },
        }));
      };
      socket.onMessage(raw => {
        if (raw === 'ping') { socket.send('pong'); return; }
        const message = JSON.parse(String(raw));
        if (message.type === 'sync') socket.send(JSON.stringify({ type: 'clock', clientTime: message.clientTime, serverNow: now }));
        if (message.type === 'command' && message.action === 'finish' && message.hallId === 'hall-one') {
          finishRequests += 1;
          socket.send(JSON.stringify({ type: 'ack', id: message.id }));
          publish('finished');
        }
      });
      emitters.push(send);
      send();
    });
    await page.goto('./');
    await enterHall(page, '1');
    await expect(page.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
    await expect(page.locator('.reminder')).toHaveCount(0);
    const observer = await context.newPage();
    await observer.clock.setFixedTime(now);
    await observer.goto('./'); await enterHall(observer, '2');
    await navigate(observer, '各廳狀態');
    const observedHall = observer.locator('.hall-card', { hasText: '第1廳' });
    publish('due');
    await expect(page.locator('.reminder h3')).toHaveText(qaMinutes === 0 ? '時間到' : '預定時間到');
    await expect(observer.locator('.reminder')).toHaveCount(0);
    await page.getByRole('dialog').getByRole('button', { name: '還在進行', exact: true }).click();
    await expect(page.getByRole('timer')).toHaveText('+00:00');
    await expect(page.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
    publish('overtime');
    await expect(page.getByRole('timer')).toHaveText('+02:00');
    await expect(page.locator('.phase-label')).toHaveText('超時進行中');
    await expect(observedHall).toContainText('超時中');
    await expect(observedHall).toContainText('+02:00');
    await expect(observedHall).not.toContainText('本場已完成');
    publish('overtime');
    await expect(page.locator('.reminder')).toHaveCount(0);
    await page.locator('.timer-card').getByRole('button', { name: '結束議程', exact: true }).click();
    await expect(page.locator('.timer-card .status-pill')).toHaveText('已結束');
    await expect(page.getByRole('button', { name: '準備下一場', exact: true })).toBeVisible();
    await expect(observedHall.locator('.hall-status')).toHaveText('休息中');
    await expect(observedHall.locator('.hall-status')).not.toHaveClass(/running/);
    await expect(observedHall).toContainText('本場已完成');
    expect(finishRequests).toBe(1);
  });
}
