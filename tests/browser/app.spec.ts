import { test, expect } from '@playwright/test';
import { unzipSync, strFromU8 } from 'fflate';
import fs from 'node:fs/promises';

test('manual timing, all reminder boundaries, pause, refresh and exports', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.clock.install({ time: new Date('2026-12-13T10:00:00+08:00') });
  await page.goto('./');
  await expect(page.getByRole('timer')).toHaveText('35:00');
  await expect(page.getByRole('button', { name: '開始議程', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('desktop.png'), fullPage: true });
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.clock.fastForward(1800000);
  await expect(page.getByRole('dialog')).toContainText('剩下 5 分鐘');
  await page.getByRole('button', { name: '已舉牌，繼續計時' }).click();
  await page.clock.fastForward(180000);
  await expect(page.getByRole('dialog')).toContainText('剩下 2 分鐘');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '暫停／休息', exact: true }).click();
  const paused = await page.getByRole('timer').innerText();
  await page.clock.fastForward(600000); await expect(page.getByRole('timer')).toHaveText(paused);
  await page.getByRole('button', { name: '繼續計時', exact: true }).click();
  await page.clock.fastForward(120000);
  await expect(page.getByRole('dialog')).toContainText('時間到');
  await expect(page.getByRole('timer')).toHaveText('05:00');
  await page.screenshot({ path: info.outputPath('reminder.png') });
  const rect = await page.getByRole('dialog').boundingBox(); const size = page.viewportSize()!;
  expect(Math.abs(rect!.x + rect!.width / 2 - size.width / 2)).toBeLessThan(2);
  expect(Math.abs(rect!.y + rect!.height / 2 - size.height / 2)).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await page.clock.fastForward(300000); await expect(page.getByRole('dialog')).toContainText('議程結束');
  await page.getByRole('button', { name: '知道了', exact: true }).click();
  await page.getByRole('button', { name: '當日報表' }).click();
  for (const format of ['Excel', 'PNG 圖片', 'HTML 網頁']) {
    await page.getByText(format, { exact: true }).click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '下載報表' }).click();
    const download = await downloadPromise; const file = info.outputPath(download.suggestedFilename()); await download.saveAs(file);
    const bytes = await fs.readFile(file);
    if (format === 'Excel') {
      const files = unzipSync(bytes); expect(Object.keys(files)).toContain('xl/worksheets/sheet3.xml');
      expect(strFromU8(files['xl/worksheets/sheet3.xml'])).toContain('剩下 5 分鐘');
      expect(strFromU8(files['xl/worksheets/sheet2.xml'])).toContain('已完成');
    } else if (format === 'PNG 圖片') expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    else { expect(bytes.toString()).toContain('操作與提醒紀錄'); expect(bytes.toString()).toContain('繼續計時'); }
  }
  expect(errors).toEqual([]);
});

test('refresh continues the running timer and preview does not start it', async ({ page }) => {
  await page.goto('./'); await page.getByText('試看提醒', { exact: true }).click();
  await page.getByRole('button', { name: '剩下 5 分鐘', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('這是試看畫面'); await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '開始議程', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '開始議程', exact: true }).click();
  await page.reload(); await expect(page.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
});

test('mobile has no horizontal overflow and usable controls', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('./');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.getByRole('button', { name: '開始議程', exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('mobile.png'), fullPage: true });
});

test('two people operate separate halls, see shared status and preserve shared records', async ({ browser, request }, info) => {
  const api = process.env.SYNC_URL || 'http://127.0.0.1:8787';
  const result = await request.post(`${api}/api/boards`, { data: { name: '多廳測試 <safe>', hallName: 'A 廳', config: { title: 'A 的議程', totalMinutes: 40, qaMinutes: 5 } } });
  expect(result.ok()).toBeTruthy(); const { board } = await result.json();
  const ca = await browser.newContext(), cb = await browser.newContext();
  const a = await ca.newPage(), b = await cb.newPage();
  await Promise.all([a.goto(`./#board=${board.code}`), b.goto(`./#board=${board.code}`)]);
  await expect(a.getByText('2 人在線')).toBeVisible();
  await b.getByRole('button', { name: '新增議程廳' }).click();
  await b.getByRole('textbox', { name: '你負責的議程廳' }).fill('B 廳');
  await b.getByRole('button', { name: '新增並選擇此廳' }).click();
  await expect(b.getByText('目前負責 · B 廳')).toBeVisible();
  await expect(a.locator('.hall-card', { hasText: 'B 廳' })).toContainText('休息中');
  await Promise.all([a.getByRole('button', { name: '開始議程', exact: true }).click(), b.getByRole('button', { name: '開始議程', exact: true }).click()]);
  await expect(b.locator('.hall-card', { hasText: 'A 廳' })).toContainText('計時中');
  await expect(a.locator('.hall-card', { hasText: 'B 廳' })).toContainText('計時中');
  await a.getByRole('button', { name: '暫停／休息', exact: true }).click();
  await expect(b.locator('.hall-card', { hasText: 'A 廳' })).toContainText('休息中');
  await expect(b.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
  await a.getByRole('button', { name: '重設', exact: true }).click(); await a.getByRole('button', { name: '重設本廳' }).click();
  await expect(a.getByRole('button', { name: '開始議程', exact: true })).toBeVisible();
  await expect(b.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
  await a.screenshot({ path: info.outputPath('shared-board.png'), fullPage: true });
  const report = await request.get(`${api}/api/boards/${board.code}/report?day=${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())}`);
  const data = await report.json(); expect(data.sessions).toHaveLength(2);
  expect(data.sessions.find((s: any) => s.hallName === 'A 廳').status).toBe('reset');
  expect(data.sessions.find((s: any) => s.hallName === 'B 廳').status).toBe('running');
  await b.reload(); await expect(b.getByText('目前負責 · B 廳')).toBeVisible();
  await expect(b.getByRole('button', { name: '暫停／休息', exact: true })).toBeVisible();
  await cb.setOffline(true);
  await expect(b.getByText('正在重新連線。倒數持續顯示，恢復連線後即可操作。')).toBeVisible();
  await a.getByRole('button', { name: '開始議程', exact: true }).click();
  await cb.setOffline(false);
  await expect(b.getByText('2 人在線')).toBeVisible();
  await expect(b.locator('.hall-card', { hasText: 'A 廳' })).toContainText('計時中');
  await ca.close(); await cb.close();
});
