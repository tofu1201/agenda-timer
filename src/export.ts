import { zipSync, strToU8 } from 'fflate';
import { activeInRange, dayString } from '../shared/history.ts';
import { labels, timeString } from '../shared/timer.ts';
import type { DailyReport, EventKind } from '../shared/types.ts';

const xml = (value: unknown) => String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const time = (at: number | null) => at === null ? '—' : new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(at);
const status = { running: '計時中', paused: '休息（暫停）', finished: '已結束', reset: '已重設' };
const eventLabels: Record<EventKind, string> = { ...labels, start: '開始議程', pause: '暫停／休息', resume: '繼續計時', reset: '重設議程', finish: '結束議程' };
type Row = (string | number)[];
function tables(report: DailyReport): { name: string; rows: Row[] }[] {
  const summary: Row[] = [['議程廳', '場次', '完成場次', '當日計時合計', '匯出時狀態']];
  for (const hall of report.halls) {
    const sessions = report.sessions.filter(s => s.hallId === hall.id);
    summary.push([hall.name, sessions.length, sessions.filter(s => s.status === 'finished').length,
      timeString(sessions.reduce((sum, s) => sum + s.dailyActiveMs, 0)), hall.status]);
  }
  const sessions: Row[] = [['議程廳', '議程名稱', '開始時間（台北）', '結束時間（台北）', '狀態', '總長（分）', 'Q&A（分）', '當日計時', '超時時長', '暫停次數']];
  for (const s of report.sessions) {
    const activeMs = activeInRange(s, s.startedAt, report.generatedAt, report.generatedAt);
    const overtimeMs = Math.max(0, activeMs - s.config.totalMinutes * 60_000);
    const overdue = activeMs >= s.config.totalMinutes * 60_000 && (s.status === 'running' || s.status === 'paused');
    const label = overdue ? s.status === 'paused' ? '超時暫停' : '超時進行中' : s.status === 'finished' && overtimeMs > 0 ? '超時結束' : status[s.status];
    sessions.push([s.hallName, s.title, time(s.startedAt), time(s.endedAt), label,
      s.config.totalMinutes, s.config.qaMinutes, timeString(s.dailyActiveMs), timeString(overtimeMs), s.events.filter(e => e.kind === 'pause').length]);
  }
  const events: Row[] = [['時間（台北）', '議程廳', '議程名稱', '事件', '已計時']];
  const flat = report.sessions.flatMap(s => s.events.filter(e => dayString(e.at) === report.day).map(e => ({ s, e }))).sort((a, b) => a.e.at - b.e.at);
  for (const { s, e } of flat) events.push([time(e.at), s.hallName, s.title, eventLabels[e.kind], timeString(e.elapsedMs)]);
  return [{ name: '各廳總覽', rows: summary }, { name: '議程明細', rows: sessions }, { name: '操作與提醒紀錄', rows: events }];
}
function download(data: Blob, filename: string) {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
function filename(report: DailyReport) { return `${report.boardName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 60)}_${report.day}`; }
function excel(report: DailyReport) {
  const sheets = tables(report);
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, content: string) => { files[path] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + content); };
  put('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  put('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  put('xl/workbook.xml', `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  put('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  put('xl/styles.xml', '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF223247"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0" xfId="0"/><xf fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  sheets.forEach((sheet, i) => {
    const all: Row[] = [[report.boardName, report.day, '時區：Asia/Taipei'], ...sheet.rows];
    put(`xl/worksheets/sheet${i + 1}.xml`, `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${String.fromCharCode(64 + sheet.rows[0].length)}${all.length}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${sheet.rows[0].map((_, j) => `<col min="${j + 1}" max="${j + 1}" width="24" customWidth="1"/>`).join('')}</cols><sheetData>${all.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => { const ref = `${String.fromCharCode(65 + c)}${r + 1}`; return typeof cell === 'number' ? `<c r="${ref}"><v>${cell}</v></c>` : `<c r="${ref}" t="inlineStr" s="${r === 1 ? 1 : 0}"><is><t xml:space="preserve">${xml(cell)}</t></is></c>`; }).join('')}</row>`).join('')}</sheetData><autoFilter ref="A2:${String.fromCharCode(64 + sheet.rows[0].length)}${all.length}"/></worksheet>`);
  });
  download(new Blob([zipSync(files) as Uint8Array<ArrayBuffer>], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename(report) + '.xlsx');
}
function html(report: DailyReport) {
  const body = tables(report).map(sheet => `<section><h2>${xml(sheet.name)}</h2><div class="scroll"><table><thead><tr>${sheet.rows[0].map(c => `<th>${xml(c)}</th>`).join('')}</tr></thead><tbody>${sheet.rows.slice(1).map(row => `<tr>${row.map(c => `<td>${xml(c)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${sheet.rows[0].length}">當日尚無紀錄</td></tr>`}</tbody></table></div></section>`).join('');
  const content = `<!doctype html><html lang="zh-Hant"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xml(report.boardName)} · ${report.day}</title><style>body{font:15px/1.6 system-ui,sans-serif;margin:0;background:#f2f5f8;color:#182431}main{max-width:1280px;margin:40px auto;padding:30px;background:white;border-radius:20px}h1{margin:0}small{color:#627084}section{margin-top:32px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;white-space:nowrap}td,th{text-align:left;padding:12px 15px;border-bottom:1px solid #dfe6ec}th{background:#1d2c3e;color:white}tbody tr:nth-child(even){background:#f5f7fa}footer{margin-top:30px;color:#627084}@media print{body,main{background:white;margin:0}main{padding:0}section{break-inside:avoid}th{color:black;background:white}}</style><main><h1>${xml(report.boardName)}</h1><p>${report.day} · 當日議程報表</p><small>時間皆為台北時間（Asia/Taipei）· 匯出時間 ${time(report.generatedAt)} · 「匯出時狀態」為產生此檔案時的狀態。</small>${body}<footer>舉牌時刻 · 此為已下載的獨立報表，可離線開啟與列印。線上紀錄保留 7 天。</footer></main></html>`;
  download(new Blob([content], { type: 'text/html;charset=utf-8' }), filename(report) + '.html');
}
async function png(report: DailyReport) {
  const sheets = tables(report).slice(0, 2);
  const rowCount = sheets.reduce((n, s) => n + s.rows.length, 0);
  const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 620 + rowCount * 54;
  if (canvas.height > 30_000) throw new Error('紀錄較多，請改用 Excel 或 HTML 匯出完整資料。');
  const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('無法建立圖片');
  ctx.fillStyle = '#101720'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  const text = (value: unknown, x: number, y: number, size = 24, color = '#edf3fa', max = 1400) => {
    ctx.font = `${size === 42 ? '600' : '400'} ${size}px system-ui,"PingFang TC",sans-serif`;
    ctx.fillStyle = color; let label = String(value);
    while (ctx.measureText(label).width > max && label.length > 1) label = label.slice(0, -2) + '…';
    ctx.fillText(label, x, y);
  };
  text('舉牌時刻  /  每日議程報表', 64, 68, 22, '#ffb36b');
  text(report.boardName, 64, 132, 42); text(report.day, 64, 183, 28, '#a8b7c8');
  text(`台北時間 · 匯出於 ${time(report.generatedAt)} · ${report.halls.length} 個議程廳 / ${report.sessions.length} 場議程`, 64, 228, 21, '#a8b7c8');
  let y = 290;
  for (const sheet of sheets) {
    text(sheet.name, 64, y, 28, '#ffb36b'); y += 24;
    const widths = sheet.rows[0].length === 5 ? [330, 210, 210, 330, 360] : [140, 190, 155, 155, 170, 105, 105, 130, 140, 110];
    sheet.rows.forEach((row, r) => {
      ctx.fillStyle = r === 0 ? '#26364a' : r % 2 ? '#17222e' : '#1a2735'; ctx.fillRect(48, y, 1504, 54);
      let x = 64;
      row.forEach((cell, c) => { text(r === 0 ? String(cell).replace('（台北）', '') : cell, x, y + 35, 19, r === 0 ? '#c2d0e0' : '#edf3fa', widths[c] - 22); x += widths[c]; });
      y += 54;
    });
    if (sheet.rows.length === 1) { text('當日尚無紀錄', 65, y + 35, 22, '#a8b7c8'); y += 54; }
    y += 66;
  }
  text('「匯出時狀態」為下載時的即時狀態。完整操作與舉牌紀錄可另外匯出 Excel 或 HTML。', 64, canvas.height - 38, 19, '#a8b7c8');
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('圖片匯出失敗'); download(blob, filename(report) + '.png');
}
export async function exportReport(report: DailyReport, format: 'xlsx' | 'png' | 'html') {
  if (format === 'xlsx') excel(report); else if (format === 'html') html(report); else await png(report);
}
