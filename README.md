# 舉牌時刻

靜音議程計時與多廳即時看板。網站：https://tofu1201.github.io/agenda-timer/

這是本次活動專用的共用看板。每個議程廳獨立開始、暫停、重設與接收提醒，同時可以看到其他廳的狀態。沒有在計時的廳顯示「休息中」。

## 使用方式

1. 開啟網站，在選廳視窗點選已建立的議程廳；沒有時，點「＋建立議程廳」並輸入廳號。
2. 進入「本廳計時」，講者開始時按「開始議程」。實際開始時間以台北時間顯示，暫停、續計與重新整理後保留首次時間。
3. 從「各廳狀態」查看其他廳的狀態、倒數與開始時間，各廳操作互不影響。
4. 從「當日報表」選日期並匯出所有廳的 Excel、PNG 或 HTML。
5. 需要換廳時，按「切換議程廳」，直接點選廳卡。設定與提醒試看從「本廳計時」開啟。

不需要登入、活動代碼或建立房間。每個人只會收到自己選擇的議程廳提醒；其他廳的卡片供查看狀態。

### 預設時間

| 按開始後 | 提醒 |
| --- | --- |
| 30 分鐘 | 剩下 5 分鐘 |
| 33 分鐘 | 剩下 2 分鐘 |
| 35 分鐘 | 時間到，進入 5 分鐘 Q&A |
| 40 分鐘 | 議程結束 |

總長與 Q&A 可調整。提醒為本頁中央視窗，全程不播放聲音；可選擇啟用瀏覽器支援的靜音桌面通知。瀏覽器無法強制把背景分頁或其他 App 切回最上層，因此使用時應保持頁面開啟，並在需要時允許靜音通知。螢幕休眠、網路中斷或瀏覽器節流可能延後顯示提醒；回到頁面後會以實際經過時間校正，只顯示最新提醒。

### 報表與保存期限

- 線上只保存最近 7 天紀錄，Durable Object alarm 會自動清除到期紀錄；看板連續 7 天沒有操作也會清除。
- 報表以台北時間（Asia/Taipei）分日；跨午夜的議程按各日實際計時區段計算，暫停時間不計入。
- Excel 為標準 `.xlsx`，含各廳總覽、議程明細、操作與提醒紀錄三張工作表。
- PNG 為各廳總覽與議程明細；HTML 含完整紀錄，可離線開啟與列印。
- 下載的檔案由使用者自行保存，不受線上 7 天期限影響。

## 部署架構與費用

前端為 React + TypeScript 靜態網站，部署在公開 GitHub 儲存庫的 GitHub Pages。同步服務為 Cloudflare Workers + SQLite-backed Durable Objects，使用 WebSocket Hibernation；不需要另外租伺服器或資料庫。本次活動自動使用同一個 Durable Object，各廳使用各自的計時狀態與版本號，並以伺服器時間同步。

Cloudflare Workers Free 方案支援本架構。官方免費額度包含每日 100,000 次 Durable Object 請求、13,000 GB-s 執行時間、500 萬列讀取、10 萬列寫入及總計 5 GB SQLite 資料；免費方案超額會拒絕操作，不會自動升級。請使用 **Workers Free** 方案；既有 Workers Paid 帳號有不同的超額計費規則。本程式不會申請或升級付費方案。支援最多 30 廳、60 個同時連線。

官方價格：https://developers.cloudflare.com/durable-objects/platform/pricing/

本次活動共用網址，以廳號選擇操作對象，不另做登入驗證。程式不記錄真實姓名、電子郵件或定位，不含追蹤或廣告。部署金鑰不會打包到前端或提交到 GitHub。

## 本機開發

需求：Node.js 24+。

```sh
npm ci
npm run worker:dev   # 終端機 1：http://127.0.0.1:8787
npm run dev          # 終端機 2：http://127.0.0.1:5173
```

```sh
npm test
npm run check:worker
npm run test:e2e     # 本機 Mac 使用已安裝的 Google Chrome
npm run build
```

### 正式部署

```sh
npx wrangler login
npm run worker:deploy
gh variable set VITE_SYNC_URL --body 'https://你的同步服務.workers.dev'
```

GitHub Repository Settings → Pages 設為 GitHub Actions；推送 `main` 後，工作流程會驗證並部署前端。第一次先部署 Worker 並設定 `VITE_SYNC_URL`。正式建置需要此變數才能自動同步本次活動。

開發環境的 `?solo=1` 僅供加速時鐘測試使用；正式版一律自動進入本次活動。
