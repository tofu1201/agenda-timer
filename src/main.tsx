import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { store } from './store.ts';
import { labels, normalize, reminderSchedule, snapshot, threshold, timeString } from '../shared/timer.ts';
import type { Config, ReminderKind } from '../shared/timer.ts';
import { dayString } from '../shared/history.ts';
import { exportReport } from './export.ts';
import './style.css';

type View = 'timer' | 'halls' | 'reports';
const views: { id: View; label: string; icon: string }[] = [
  { id: 'timer', label: '本廳計時', icon: 'timer' },
  { id: 'halls', label: '各廳狀態', icon: 'grid' },
  { id: 'reports', label: '當日報表', icon: 'download' },
];
const clocks = [false, true].map(seconds => new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23',
}));
function currentView(): View {
  return views.find(view => `#${view.id}` === location.hash)?.id || 'timer';
}
function StartTime({ at, seconds = false }: { at: number | null; seconds?: boolean }) {
  return at == null ? <strong>尚未開始</strong> : <time dateTime={new Date(at).toISOString()}>{clocks[Number(seconds)].format(at)}</time>;
}

const paths: Record<string, React.ReactNode> = {
  timer: <><circle cx="12" cy="14" r="8"/><path d="M10 2h4m-2 4v8l4 2"/></>,
  play: <path d="m8 5 11 7-11 7z"/>, pause: <><path d="M8 5v14M16 5v14"/></>,
  reset: <><path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/></>,
  hand: <><path d="M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v8-4a1.5 1.5 0 0 1 3 0v7c0 4-2 6-6 6h-2c-3 0-5-2-6-4l-3-5c-1-2 1-3 2-2l3 3"/></>,
  sound: <><path d="m11 5-6 4H2v6h3l6 4V5m5 4 6 6m0-6-6 6M2 2l20 20"/></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  plus: <path d="M12 5v14M5 12h14"/>, minus: <path d="M5 12h14"/>, x: <path d="m6 6 12 12M6 18 18 6"/>,
  check: <path d="m5 12 4 4L20 5"/>, down: <path d="m6 9 6 6 6-6"/>,
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>,
  copy: <><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/></>,
  coffee: <><path d="M4 8h13v7a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zm13 1h2a3 3 0 0 1 0 6h-2M7 2v3m5-3v3"/></>,
  bell: <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-9 12h6"/>,
  settings: <><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/></>,
  expand: <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>,
  arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>,
  link: <><path d="m10 13 4-4m-7 6-1 1a4 4 0 0 0 6 6l4-4a4 4 0 0 0 0-6M17 9l1-1a4 4 0 0 0-6-6L8 6a4 4 0 0 0 0 6"/></>,
};
function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.timer}</svg>;
}
function Modal({ title, children, close, className = '', dismissible = true }: { title: string; children: React.ReactNode; close: () => void; className?: string; dismissible?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = React.useId();
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  return <dialog ref={ref} className={`modal ${className}`} aria-labelledby={id} onCancel={e => { e.preventDefault(); if (dismissible) close(); }}>
    <header className="modal-header"><h2 id={id}>{title}</h2>{dismissible && <button className="icon-btn" onClick={close} aria-label="關閉視窗"><Icon name="x"/></button>}</header>{children}
  </dialog>;
}
function Settings() {
  const config = store.config;
  const [draft, setDraft] = useState(config);
  useEffect(() => setDraft(config), [config.title, config.totalMinutes, config.qaMinutes, store.hallId]);
  const commit = (data: Config) => { const value = normalize(data); setDraft(value); store.configure(value); };
  return <div className="settings">
    <fieldset disabled={store.state.active || !store.canOperate}>
      <label className="field">議程名稱<input maxLength={80} aria-label="議程名稱" value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} onBlur={() => commit(draft)}/></label>
      {(['totalMinutes', 'qaMinutes'] as const).map(key => <label className="field" key={key}>{key === 'totalMinutes' ? '議程總長' : '預留 Q&A'}
        <div className="number-field"><input type="number" aria-label={key === 'totalMinutes' ? '議程總長（分鐘）' : 'Q&A（分鐘）'} min={key === 'totalMinutes' ? 10 : 0} max={key === 'totalMinutes' ? 240 : Math.min(60, draft.totalMinutes - 6)} value={draft[key]} onChange={e => setDraft({ ...draft, [key]: Number(e.target.value) })} onBlur={() => commit(draft)}/><span>分鐘</span>
          <button aria-label={`${key === 'totalMinutes' ? '議程' : 'Q&A'}減少一分鐘`} onClick={() => commit({ ...draft, [key]: draft[key] - 1 })}><Icon name="minus" size={14}/></button>
          <button aria-label={`${key === 'totalMinutes' ? '議程' : 'Q&A'}增加一分鐘`} onClick={() => commit({ ...draft, [key]: draft[key] + 1 })}><Icon name="plus" size={14}/></button>
        </div></label>)}
    </fieldset>
    <p className="setting-note">{store.state.active ? '計時中暫時鎖定設定。重設後即可調整。' : <>講者時間為 <strong>{config.totalMinutes - config.qaMinutes}</strong> 分鐘，已扣除預留的 Q&A。</>}</p>
  </div>;
}
function Reminder() {
  const popup = store.popup!;
  const kind = popup.kind;
  const terminal = kind === 'sessionEnd' || kind === 'timeUp' && popup.config.qaMinutes === 0;
  const text = kind === 'fiveMinutes' ? '請舉起「5 分鐘」提醒牌，讓講者掌握時間。'
    : kind === 'twoMinutes' ? '請舉起「2 分鐘」提醒牌，提醒講者準備收尾。'
    : kind === 'timeUp' ? `請舉起「時間到」提醒牌${popup.config.qaMinutes ? `，接著進入 ${popup.config.qaMinutes} 分鐘 Q&A。` : '。預定時間已到，議程仍持續計時。'}` : '預定時間已到，請確認現場是否仍在進行。';
  return <Modal title={popup.preview ? '提醒試看' : `${popup.hallName} · 舉牌提醒`} close={() => store.dismiss()} className={`reminder ${kind}`}>
    <div className="reminder-symbol"><Icon name={terminal ? 'timer' : 'hand'} size={38}/></div>
    <h3>{labels[kind]}</h3><p>{text}</p>
    <p className="muted small">{popup.preview ? '這是試看畫面，不影響目前計時。' : terminal ? '計時持續進行，結束時請按「結束議程」。' : '計時持續進行中，確認後即可關閉此提醒。'}</p>
    {terminal && !popup.preview ? <div className="reminder-actions"><button className="button secondary" autoFocus onClick={() => store.dismiss()}>還在進行</button><button className="button primary" disabled={!store.canOperate} onClick={() => { store.action('finish'); store.dismiss(); }}><Icon name="check"/>結束議程</button></div>
      : <button className="button primary wide" autoFocus onClick={() => store.dismiss()}>{popup.preview ? '關閉試看' : '已舉牌，繼續計時'}</button>}
  </Modal>;
}
function HallSelection({ close, required = false }: { close: () => void; required?: boolean }) {
  const [number, setNumber] = useState('');
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const disabled = store.pending || store.connection !== 'connected';
  const enter = () => { location.hash = 'timer'; close(); };
  return <Modal title="選擇議程廳" close={close} dismissible={!required} className="hall-picker">
    <p className="muted">點選你負責的廳，或建立新的議程廳。</p>
    <div className="hall-picker-grid">{store.halls.map(h => { const s = snapshot(h.timer, store.now); return <button key={h.id} className={`hall-picker-card ${h.id === store.hallId ? 'selected' : ''} ${s.overdue ? 'overdue' : ''}`} aria-label={h.name} aria-pressed={h.id === store.hallId} disabled={disabled} onClick={() => { store.selectHall(h.id); enter(); }}>
      <Icon name="grid" size={22}/><strong>{h.name}</strong><small>{h.timer.status === 'idle' && h.timer.delayed ? '已延後' : s.overdue ? h.timer.status === 'paused' ? '超時暫停' : '超時中' : h.id === store.hallId ? '目前負責' : h.timer.config.title}</small>
    </button>; })}
      <button className={`hall-picker-card create-hall ${creating ? 'selected' : ''}`} aria-expanded={creating} aria-controls="new-hall-form" disabled={disabled} onClick={() => setCreating(!creating)}><Icon name="plus" size={24}/><strong>建立議程廳</strong><small>輸入新的廳號</small></button>
    </div>
    {creating && <form id="new-hall-form" className="create-hall-form" onSubmit={e => { e.preventDefault(); setError(''); try { store.selectNumber(number); enter(); } catch (e) { setError((e as Error).message); } }}>
      <label className="field">議程廳號碼<input aria-label="議程廳號碼" type="text" inputMode="numeric" autoComplete="off" maxLength={3} placeholder="例如：1" value={number} onChange={e => setNumber(e.target.value)} required autoFocus/></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary wide" disabled={disabled}>{store.pending ? '正在進入…' : '建立並進入'}</button>
    </form>}
    <p className="small muted retention-note">只有你負責的廳會彈出舉牌提醒。</p>
  </Modal>;
}
function Reports() {
  const [day, setDay] = useState(dayString());
  const [format, setFormat] = useState<'xlsx' | 'png' | 'html'>('xlsx');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { const report = await store.report(day); await exportReport(report, format); store.message('報表已下載，可自行長期保存。'); }
    catch (e) { setError(e instanceof Error ? e.message : '匯出失敗'); } finally { setBusy(false); }
  }
  return <section className="report-card" aria-label="當日報表匯出">
    <h2>匯出議程紀錄</h2>
    <p className="muted">{store.board ? `匯出「${store.board.name}」各廳的議程狀況。` : '匯出本瀏覽器的獨立計時紀錄。'}</p>
    <form onSubmit={submit}><label className="field">報表日期（台北時間）<input aria-label="報表日期" type="date" min={dayString(Date.now() - 6 * 86_400_000)} max={dayString()} value={day} onChange={e => setDay(e.target.value)} required/></label>
      <div className="format-options">{([{ key: 'xlsx', title: 'Excel', info: '總覽、明細、操作紀錄' }, { key: 'png', title: 'PNG 圖片', info: '適合分享當日總覽' }, { key: 'html', title: 'HTML 網頁', info: '完整報表，可離線列印' }] as const).map(f => <label key={f.key} className={format === f.key ? 'selected' : ''}><input type="radio" name="format" value={f.key} checked={format === f.key} onChange={() => setFormat(f.key)}/><span><strong>{f.title}</strong><small>{f.info}</small></span></label>)}</div>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary wide" disabled={busy}>{busy ? '正在整理報表…' : <><Icon name="download"/>下載報表</>}</button>
    </form><p className="small muted retention-note">線上只保留最近 7 天，逾期自動刪除。匯出的檔案可自行保存。</p>
  </section>;
}
function App() {
  useSyncExternalStore(store.subscribe, store.getVersion);
  const [view, setView] = useState<View>(currentView);
  const [modal, setModal] = useState<'' | 'hall' | 'settings' | 'reset'>('');
  const hall = store.hall, timer = hall.timer, state = store.state, config = store.config;
  const schedule = reminderSchedule(timer, store.now);
  const deadline = schedule.find(item => item.kind === 'sessionEnd')!;
  const accent = state.overdue ? 'red' : state.qa || timer.status === 'finished' ? 'teal' : state.remaining <= 120_000 ? 'red' : 'orange';
  useEffect(() => {
    const changeView = () => {
      const next = currentView();
      if (location.hash !== `#${next}`) history.replaceState(null, '', `${location.pathname}${location.search}#${next}`);
      setView(next);
    };
    changeView();
    window.addEventListener('hashchange', changeView);
    return () => window.removeEventListener('hashchange', changeView);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (currentView() === 'timer' && e.code === 'Space' && !e.repeat && !(e.target as Element).closest('a,input,textarea,button,summary,select,[contenteditable]') && !document.querySelector('dialog[open]')) { e.preventDefault(); store.primary(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  const close = () => setModal('');
  const connected = store.connection === 'connected';
  return <div className={`app-shell accent-${accent}`}>
    <header className="app-header">
      <a className="brand" href="#timer" aria-label="舉牌時刻首頁"><span className="brand-icon"><Icon name="timer" size={26}/></span><span><strong>舉牌時刻</strong><small>AGENDA TIMER</small></span></a>
      <div className="header-context">
        <div className="connection-status"><span className={`dot ${connected ? 'online' : ''}`}/>{!store.code ? '獨立計時' : connected ? `${store.peers} 人在線` : '正在同步…'}</div>
        <button className="button compact secondary hall-switch" onClick={() => setModal('hall')} disabled={!connected || store.pending} aria-label="切換議程廳"><Icon name="grid" size={16}/><span>{store.hallId && store.board ? hall.name : '選擇議程廳'}</span><Icon name="down" size={12}/></button>
      </div>
    </header>
    <nav className="view-nav" aria-label="主要導覽">{views.map(item => <a key={item.id} href={`#${item.id}`} aria-current={view === item.id ? 'page' : undefined}><Icon name={item.icon} size={17}/>{item.label}</a>)}</nav>
    <main>
      <header className="page-header"><div><div className="eyebrow">{store.board?.name || '本次活動'}</div><h1>{views.find(item => item.id === view)!.label}</h1><p>{view === 'timer' ? `${hall.name} · 專心照顧現場，提醒交給我。` : view === 'halls' ? '每廳獨立計時，狀態即時同步。' : '下載各廳的議程總覽與操作紀錄。'}</p></div>
        {view === 'timer' && <div className="header-actions"><button className="button compact secondary" onClick={() => setModal('settings')}><Icon name="settings" size={16}/><span>本廳設定</span></button>
          <details className="preview-menu" name="timer-tools"><summary className="button compact secondary"><Icon name="hand" size={16}/><span>試看提醒</span><Icon name="down" size={12}/></summary><div>{(['fiveMinutes', 'twoMinutes', 'timeUp', 'sessionEnd'] as ReminderKind[]).map(kind => <button key={kind} onClick={e => { store.preview(kind); e.currentTarget.closest('details')?.removeAttribute('open'); }}>{labels[kind]}</button>)}</div></details>
          <details className="notification-menu" name="timer-tools"><summary className={`button compact secondary notification-toggle ${store.notifications ? 'enabled' : ''}`}><Icon name="bell" size={16}/><span>{store.notifications ? '通知已啟用' : '通知設定'}</span></summary><div className="notification-options">
            <p className="notification-state">{store.canNotify ? store.notifications ? '靜音桌面通知已啟用' : '靜音桌面通知尚未啟用' : '此瀏覽器不支援靜音桌面通知'}</p>
            <button className="button secondary wide" onClick={() => store.toggleNotifications()} aria-label={store.notifications ? '關閉靜音桌面通知' : '啟用靜音桌面通知'} aria-pressed={store.notifications}>{store.notifications ? '關閉靜音通知' : '啟用靜音通知'}</button>
            <button className="button secondary wide" onClick={() => store.testNotification()}>測試通知</button>
            <p className="small muted">使用時保持網頁開啟。若未看到測試通知，請檢查瀏覽器與系統的通知設定。</p>
          </div></details>
          {document.fullscreenEnabled && <button className="icon-btn fullscreen" aria-label="切換全螢幕" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => store.message('目前無法切換全螢幕。'))}><Icon name="expand"/></button>}
        </div>}
      </header>
      {store.code && !connected && <div className="reconnect-banner" role="status">{store.board ? '正在重新連線。倒數持續顯示，恢復連線後即可操作。' : '正在載入活動狀態…'}</div>}
      {view === 'timer' && <>
      <section className="timer-card" aria-label={`${hall.name}計時器`}>
        <div className="timer-top"><div><span className="small muted">{hall.name}</span><h2>{config.title}</h2></div><span className={`status-pill ${timer.status === 'running' ? 'active' : ''} ${timer.status === 'idle' && timer.delayed ? 'delayed' : ''}`}><span className="dot"/>{state.overdue ? timer.status === 'paused' ? '超時暫停' : '超時中' : timer.status === 'running' ? state.qa ? 'Q&A 進行中' : '議程進行中' : timer.status === 'paused' ? '已暫停' : timer.status === 'finished' ? '已結束' : timer.delayed ? '已延後' : '尚未開始'}</span></div>
        <div className="phase-label">{timer.status === 'finished' ? '本場議程已結束' : state.overdue ? '超時進行中' : timer.status === 'idle' && timer.delayed ? '等待開始' : state.qa ? 'Q&A 時間' : '講者時間'}{timer.status === 'paused' && ' · 已暫停'}</div>
        <output className={`countdown ${state.overdue ? 'overdue' : ''}`} aria-label={state.overdue ? '超時時間' : '倒數時間'} role="timer" aria-live="off">{state.overdue ? `+${timeString(state.overtimeMs)}` : timer.status === 'finished' ? '00:00' : timeString(state.remaining)}</output>
        <div className="session-start"><span>實際開始時間</span><StartTime at={timer.sessionStartedAt} seconds/></div>
        <p className="next-reminder">{timer.status === 'idle' ? timer.delayed ? '議程已延後，按下開始才會計時' : '按下開始，便會自動在指定時間提醒' : timer.status === 'finished' ? <>本場已結束{state.overtimeMs > 0 && <> · 超時 <strong>+{timeString(state.overtimeMs)}</strong></>}</> : timer.status === 'paused' ? '目前已暫停，按繼續後接續計時' : state.overdue ? '議程仍在進行，現場結束時請按「結束議程」' : state.next ? <>下一次提醒 <strong>{labels[state.next]}</strong><span> · {timeString(Math.max(0, threshold(state.next, config) - state.elapsed))} 後</span></> : '計時持續進行中'}</p>
        <div className="progress" aria-hidden="true"><div style={{ width: `${state.progress * 100}%` }}/></div>
        <div className={`timer-actions ${state.active ? 'with-finish' : ''} ${timer.status === 'idle' ? 'with-delay' : ''}`}><button className="button primary start-btn" onClick={() => store.primary()} disabled={!store.canOperate}><Icon name={timer.status === 'running' ? 'pause' : timer.status === 'finished' ? 'arrow' : 'play'}/>{store.pending ? '正在同步…' : store.primaryLabel}</button>
          {timer.status === 'idle' ? <button className="button secondary delay-btn" aria-pressed={Boolean(timer.delayed)} onClick={() => store.action('delay')} disabled={!store.canOperate}><Icon name="coffee"/>{timer.delayed ? '取消延後' : '延後'}</button>
            : <>{state.active && <button className="button secondary finish-btn" onClick={() => { store.action('finish'); store.dismiss(); }} disabled={!store.canOperate}><Icon name="check"/>結束議程</button>}<button className="button secondary" onClick={() => state.active ? setModal('reset') : store.action('reset')} disabled={!store.canOperate}><Icon name="reset"/>重設</button></>}
        </div>
      </section>
      <section className="milestones" aria-label="舉牌提醒時間">
        <div className="section-heading"><h2>舉牌提醒</h2><span>{timer.status === 'paused' ? '暫停中，續計後更新' : '台北時間'}</span></div>
        <div className="milestone-grid">{schedule.slice(0, 3).map(({ kind, at, occurred }, i) => <article key={kind} className={`${state.next === kind ? 'next' : ''} ${timer.delivered.includes(kind) ? 'delivered' : ''}`}>
          <div><span>0{i + 1}</span><Icon name={timer.delivered.includes(kind) ? 'check' : 'hand'} size={17}/></div>
          <h3>{kind === 'fiveMinutes' ? '5 分鐘' : kind === 'twoMinutes' ? '2 分鐘' : '講者截止'}</h3>
          {at !== null ? <time className="milestone-clock" aria-label={`${labels[kind]}提醒時刻`} dateTime={new Date(at).toISOString()} title={clocks[1].format(at)}>{clocks[0].format(at)}</time>
            : <span className="milestone-clock empty">{occurred ? '已提醒' : timer.status === 'paused' ? '續計後更新' : timer.status === 'finished' ? '未觸發' : '開始後顯示'}</span>}
          <p>第 {threshold(kind, config) / 60_000} 分鐘{timer.delivered.includes(kind) && ' · 已提醒'}</p>
        </article>)}</div>
        <p className="qa-note"><Icon name="coffee" size={17}/><span>{config.qaMinutes ? `Q&A ${config.qaMinutes} 分鐘` : '未預留 Q&A'} · {deadline.at !== null ? <>全場預定截止 <time aria-label="全場預定截止時刻" dateTime={new Date(deadline.at).toISOString()} title={clocks[1].format(deadline.at)}>{clocks[0].format(deadline.at)}</time></>
          : timer.status === 'paused' && !deadline.occurred ? '全場截止於續計後更新' : deadline.occurred ? '已到全場預定時間' : timer.status === 'finished' ? '本場已結束' : `全場預定 ${config.totalMinutes} 分鐘`}</span></p>
      </section>
      </>}
      {view === 'halls' && <section className="hall-board" aria-label="各廳即時狀態">
        {store.board ? <><div className="hall-grid">{store.halls.map(h => {
          const s = snapshot(h.timer, store.now);
          const hallSchedule = reminderSchedule(h.timer, store.now);
          const hallDeadline = hallSchedule.find(item => item.kind === 'sessionEnd')!;
          return <article key={h.id} className={`hall-card ${h.id === store.hallId ? 'current' : ''} ${s.overdue ? 'overdue' : ''}`}>
            <div><strong>{h.name}</strong><span className={`hall-status ${s.overdue ? 'overdue' : !s.resting ? 'running' : ''}`}><span className="dot"/>{h.timer.status === 'idle' && h.timer.delayed ? '已延後' : s.overdue ? h.timer.status === 'paused' ? '超時暫停' : '超時中' : s.resting ? '休息中' : s.qa ? 'Q&A 中' : '計時中'}</span></div>
            <p>{h.timer.config.title}</p>
            <div className="hall-start"><span>實際開始時間</span><StartTime at={h.timer.sessionStartedAt}/></div>
            <dl className="hall-schedule">{hallSchedule.slice(0, 3).map(({ kind, at, occurred }) => <div key={kind}>
              <dt>{kind === 'fiveMinutes' ? '剩 5 分鐘' : kind === 'twoMinutes' ? '剩 2 分鐘' : '講者截止'}</dt>
              <dd>{at !== null ? <time aria-label={`${h.name}${labels[kind]}提醒時刻`} dateTime={new Date(at).toISOString()} title={clocks[1].format(at)}>{clocks[0].format(at)}</time>
                : <span>{occurred ? '已提醒' : h.timer.status === 'paused' ? '續計後更新' : h.timer.status === 'finished' ? '未觸發' : '開始後顯示'}</span>}</dd>
            </div>)}</dl>
            <p className="hall-deadline"><span>全場預定截止</span>{hallDeadline.at !== null ? <time aria-label={`${h.name}全場預定截止時刻`} dateTime={new Date(hallDeadline.at).toISOString()} title={clocks[1].format(hallDeadline.at)}>{clocks[0].format(hallDeadline.at)}</time>
              : <span>{hallDeadline.occurred ? '已到預定時間' : h.timer.status === 'paused' ? '續計後更新' : h.timer.status === 'finished' ? '本場已結束' : '開始後顯示'}</span>}</p>
            <div className="hall-bottom"><span className={s.resting ? 'resting' : ''}>{s.resting ? <><Icon name="coffee" size={16}/>{h.timer.status === 'paused' ? `已暫停 · ${s.overdue ? '+' + timeString(s.overtimeMs) : timeString(s.remaining)}` : h.timer.status === 'finished' ? '本場已完成' : h.timer.delayed ? '等待開始' : '尚未開始'}</> : s.overdue ? `+${timeString(s.overtimeMs)}` : timeString(s.remaining)}</span><small>{h.id === store.hallId ? '我負責的廳' : '同步狀態'}</small></div>
          </article>;
        })}</div><p className="small muted board-footnote">只會收到自己負責議程廳的提醒，其他廳的狀態會自動更新。</p></>
          : <div className="empty-board"><span className="empty-icon"><Icon name="grid" size={25}/></span><span><strong>正在載入各廳狀態</strong><small>每個廳開始使用後，狀態就會自動顯示在這裡。</small></span></div>}
      </section>}
      {view === 'reports' && <Reports/>}
    </main>
    <footer><span><Icon name="sound" size={14}/>全程靜音 · 使用時保持此頁開啟</span><span>紀錄保留 7 天 · 台北時間</span></footer>
    {store.toast && <div className="toast" role="status">{store.toast}</div>}
    {store.popup && <Reminder/>}
    {store.board && !store.hallId && <HallSelection close={() => {}} required/>}
    {modal === 'hall' && Boolean(store.hallId) && <HallSelection close={close}/>}
    {modal === 'settings' && <Modal title="本廳設定" close={close}><Settings/><button className="button secondary wide settings-done" onClick={close}>完成</button></Modal>}
    {modal === 'reset' && <Modal title="重設本廳計時？" close={close}><p className="muted">會清除「{hall.name}」目前的倒數，保留操作紀錄。其他廳不受影響。</p><div className="modal-actions"><button className="button secondary" onClick={close} autoFocus>取消</button><button className="button primary" onClick={() => { store.action('reset'); store.dismiss(); close(); }}>重設本廳</button></div></Modal>}

  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
