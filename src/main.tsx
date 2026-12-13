import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { store } from './store.ts';
import { labels, normalize, snapshot, threshold, timeString } from '../shared/timer.ts';
import type { Config, ReminderKind } from '../shared/timer.ts';
import { dayString } from '../shared/history.ts';
import { exportReport } from './export.ts';
import './style.css';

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
  expand: <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>,
  arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>,
  link: <><path d="m10 13 4-4m-7 6-1 1a4 4 0 0 0 6 6l4-4a4 4 0 0 0 0-6M17 9l1-1a4 4 0 0 0-6-6L8 6a4 4 0 0 0 0 6"/></>,
};
function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] || paths.timer}</svg>;
}
function Modal({ title, children, close, className = '' }: { title: string; children: React.ReactNode; close: () => void; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = React.useId();
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  return <dialog ref={ref} className={`modal ${className}`} aria-labelledby={id} onCancel={e => { e.preventDefault(); close(); }}>
    <header className="modal-header"><h2 id={id}>{title}</h2><button className="icon-btn" onClick={close} aria-label="關閉視窗"><Icon name="x"/></button></header>{children}
  </dialog>;
}
function Settings() {
  const config = store.config;
  const [draft, setDraft] = useState(config);
  const [open, setOpen] = useState(innerWidth > 900);
  useEffect(() => setDraft(config), [config.title, config.totalMinutes, config.qaMinutes, store.hallId]);
  const commit = (data: Config) => { const value = normalize(data); setDraft(value); store.configure(value); };
  return <details className="settings" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>本廳設定 <Icon name="down" size={14}/></summary>
    <fieldset disabled={store.state.active || !store.canOperate}>
      <label className="field">議程名稱<input maxLength={80} aria-label="議程名稱" value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} onBlur={() => commit(draft)}/></label>
      {(['totalMinutes', 'qaMinutes'] as const).map(key => <label className="field" key={key}>{key === 'totalMinutes' ? '議程總長' : '預留 Q&A'}
        <div className="number-field"><input type="number" aria-label={key === 'totalMinutes' ? '議程總長（分鐘）' : 'Q&A（分鐘）'} min={key === 'totalMinutes' ? 10 : 0} max={key === 'totalMinutes' ? 240 : Math.min(60, draft.totalMinutes - 6)} value={draft[key]} onChange={e => setDraft({ ...draft, [key]: Number(e.target.value) })} onBlur={() => commit(draft)}/><span>分鐘</span>
          <button aria-label={`${key === 'totalMinutes' ? '議程' : 'Q&A'}減少一分鐘`} onClick={() => commit({ ...draft, [key]: draft[key] - 1 })}><Icon name="minus" size={14}/></button>
          <button aria-label={`${key === 'totalMinutes' ? '議程' : 'Q&A'}增加一分鐘`} onClick={() => commit({ ...draft, [key]: draft[key] + 1 })}><Icon name="plus" size={14}/></button>
        </div></label>)}
    </fieldset>
    <p className="setting-note">{store.state.active ? '計時中暫時鎖定設定。重設後即可調整。' : <>講者時間為 <strong>{config.totalMinutes - config.qaMinutes}</strong> 分鐘，已扣除預留的 Q&A。</>}</p>
  </details>;
}
function Reminder() {
  const popup = store.popup!;
  const kind = popup.kind;
  const terminal = kind === 'sessionEnd' || kind === 'timeUp' && popup.config.qaMinutes === 0;
  const text = kind === 'fiveMinutes' ? '請舉起「5 分鐘」提醒牌，讓講者掌握時間。'
    : kind === 'twoMinutes' ? '請舉起「2 分鐘」提醒牌，提醒講者準備收尾。'
    : kind === 'timeUp' ? `請舉起「時間到」提醒牌${popup.config.qaMinutes ? `，接著進入 ${popup.config.qaMinutes} 分鐘 Q&A。` : '，本場議程已結束。'}` : 'Q&A 時間結束，請準備下一場議程。';
  return <Modal title={popup.preview ? '提醒試看' : `${popup.hallName} · 舉牌提醒`} close={() => store.dismiss()} className={`reminder ${kind}`}>
    <div className="reminder-symbol"><Icon name={terminal ? 'check' : 'hand'} size={38}/></div>
    <h3>{labels[kind]}</h3><p>{text}</p>
    <p className="muted small">{popup.preview ? '這是試看畫面，不影響目前計時。' : terminal ? '本場計時已完成。' : '計時持續進行中，確認後即可關閉此提醒。'}</p>
    <button className="button primary wide" autoFocus onClick={() => store.dismiss()}>{popup.preview ? '關閉試看' : terminal ? '知道了' : '已舉牌，繼續計時'}</button>
  </Modal>;
}
function Connection({ close }: { close: () => void }) {
  const [tab, setTab] = useState<'create' | 'join'>(store.board ? 'join' : 'create');
  const [name, setName] = useState('今日議程看板');
  const [hallName, setHallName] = useState('A 廳');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { if (tab === 'create') await store.createBoard(name, hallName); else await store.joinBoard(code); close(); }
    catch (e) { setError(e instanceof Error ? e.message : '連線失敗'); } finally { setBusy(false); }
  }
  return <Modal title="連線多廳看板" close={close}>
    <p className="muted">各廳獨立計時，共享即時狀態。看板代碼只分享給工作人員，持有代碼即可操作各廳。</p>
    <div className="tabs"><button className={tab === 'create' ? 'selected' : ''} onClick={() => setTab('create')}>建立看板</button><button className={tab === 'join' ? 'selected' : ''} onClick={() => setTab('join')}>加入看板</button></div>
    <form onSubmit={submit}>
      {tab === 'create' ? <><label className="field">活動／看板名稱<input required maxLength={64} value={name} onChange={e => setName(e.target.value)}/></label><label className="field">你負責的議程廳<input required maxLength={64} value={hallName} onChange={e => setHallName(e.target.value)}/></label></>
        : <label className="field">看板代碼<input autoCapitalize="characters" autoComplete="off" placeholder="例如 ABCD-EFGH-JKLM" required value={code} onChange={e => setCode(e.target.value)} /><span className="small muted">加入後可選擇負責的廳，或新增自己的廳。</span></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary wide" disabled={busy || !store.canSync}>{busy ? '正在連線…' : tab === 'create' ? '建立並連線' : '加入看板'}</button>
    </form><p className="small muted retention-note">紀錄保留 7 天，自動清除。下載的報表不受此期限限制。</p>
  </Modal>;
}
function Reports({ close }: { close: () => void }) {
  const [day, setDay] = useState(dayString());
  const [format, setFormat] = useState<'xlsx' | 'png' | 'html'>('xlsx');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { const report = await store.report(day); await exportReport(report, format); store.message('報表已下載，可自行長期保存。'); }
    catch (e) { setError(e instanceof Error ? e.message : '匯出失敗'); } finally { setBusy(false); }
  }
  return <Modal title="匯出當日報表" close={close}>
    <p className="muted">{store.board ? `匯出「${store.board.name}」各廳的議程狀況。` : '匯出本瀏覽器的獨立計時紀錄。'}</p>
    <form onSubmit={submit}><label className="field">報表日期（台北時間）<input aria-label="報表日期" type="date" min={dayString(Date.now() - 6 * 86_400_000)} max={dayString()} value={day} onChange={e => setDay(e.target.value)} required/></label>
      <div className="format-options">{([{ key: 'xlsx', title: 'Excel', info: '總覽、明細、操作紀錄' }, { key: 'png', title: 'PNG 圖片', info: '適合分享當日總覽' }, { key: 'html', title: 'HTML 網頁', info: '完整報表，可離線列印' }] as const).map(f => <label key={f.key} className={format === f.key ? 'selected' : ''}><input type="radio" name="format" value={f.key} checked={format === f.key} onChange={() => setFormat(f.key)}/><span><strong>{f.title}</strong><small>{f.info}</small></span></label>)}</div>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary wide" disabled={busy}>{busy ? '正在整理報表…' : <><Icon name="download"/>下載報表</>}</button>
    </form><p className="small muted retention-note">線上只保留最近 7 天，逾期自動刪除。匯出的檔案可自行保存。</p>
  </Modal>;
}
function App() {
  useSyncExternalStore(store.subscribe, store.getVersion);
  const [modal, setModal] = useState<'' | 'connect' | 'report' | 'reset' | 'add' | 'leave'>('');
  const [newHall, setNewHall] = useState('');
  const hall = store.hall, timer = hall.timer, state = store.state, config = store.config;
  const accent = state.qa || timer.status === 'finished' ? 'teal' : state.remaining <= 120_000 ? 'red' : 'orange';
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !(e.target as Element).closest('input,textarea,button,summary,select,[contenteditable]') && !document.querySelector('dialog[open]')) { e.preventDefault(); store.primary(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  const close = () => setModal('');
  const connected = store.connection === 'connected';
  return <div className={`app-shell accent-${accent}`}>
    <aside className="sidebar">
      <a className="brand" href={location.pathname} onClick={e => e.preventDefault()} aria-label="舉牌時刻首頁"><span className="brand-icon"><Icon name="timer" size={28}/></span><span><strong>舉牌時刻</strong><small>AGENDA TIMER</small></span></a>
      <Settings/>
      <div className="connection-section"><div className="eyebrow">一起掌握現場</div>
        {store.board ? <><div className="board-name">{store.board.name}</div><div className="connection-status"><span className={`dot ${connected ? 'online' : ''}`}/>{connected ? `${store.peers} 人在線` : '重新連線中…'}</div>
          <button className="code" aria-label="複製看板連結" onClick={() => store.copyInvite()}>{store.code.match(/.{1,4}/g)?.join('-')}<Icon name="copy" size={14}/></button>
          <button className="text-btn muted" onClick={() => setModal('leave')}>離開看板</button></>
          : <><p className="muted small">各廳自行計時，也能隨時看到其他廳的進度。</p><button className="button secondary wide" onClick={() => setModal('connect')}><Icon name="link"/>連線多廳看板</button></>}
      </div>
      <div className="quiet-note"><span><Icon name="sound" size={16}/>全程靜音</span><p>計時中會盡可能保持螢幕喚醒。<br/>使用時請保持此頁開啟。</p><button className="text-btn" onClick={() => store.toggleNotifications()}><Icon name="bell" size={14}/>{store.notifications ? '已啟用靜音桌面通知' : '啟用靜音桌面通知'}</button></div>
    </aside>
    <main>
      <header className="page-header"><div><div className="eyebrow">{store.board ? `${store.board.name} / ${hall.name}` : 'YOUR QUIET STAGE PARTNER'}</div><h1>議程計時</h1><p>專心照顧現場，提醒交給我。</p></div>
        <div className="header-actions"><button className="button compact secondary" onClick={() => setModal('report')}><Icon name="download" size={16}/><span>當日報表</span></button>
          <details className="preview-menu"><summary className="button compact secondary"><Icon name="hand" size={16}/><span>試看提醒</span><Icon name="down" size={12}/></summary><div>{(['fiveMinutes', 'twoMinutes', 'timeUp', 'sessionEnd'] as ReminderKind[]).map(kind => <button key={kind} onClick={e => { store.preview(kind); e.currentTarget.closest('details')?.removeAttribute('open'); }}>{labels[kind]}</button>)}</div></details>
          {document.fullscreenEnabled && <button className="icon-btn fullscreen" aria-label="切換全螢幕" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => store.message('目前無法切換全螢幕。'))}><Icon name="expand"/></button>}
        </div>
      </header>
      {store.code && !connected && <div className="reconnect-banner" role="status">{store.board ? '正在重新連線。倒數持續顯示，恢復連線後即可操作。' : '正在連線看板…'}</div>}
      <section className="timer-card" aria-label={`${hall.name}計時器`}>
        <div className="timer-top"><div><span className="small muted">{store.board ? `目前負責 · ${hall.name}` : '獨立計時'}</span><h2>{config.title}</h2></div><span className={`status-pill ${timer.status === 'running' ? 'active' : ''}`}><span className="dot"/>{timer.status === 'running' ? state.qa ? 'Q&A 進行中' : '議程進行中' : '休息中'}</span></div>
        <div className="phase-label">{timer.status === 'finished' ? '本場議程已結束' : state.qa ? 'Q&A 時間' : '講者時間'}{timer.status === 'paused' && ' · 已暫停'}</div>
        <output className="countdown" aria-label="倒數時間" role="timer" aria-live="off">{timeString(state.remaining)}</output>
        <p className="next-reminder">{timer.status === 'idle' ? '按下開始，便會自動在指定時間提醒' : timer.status === 'paused' ? '目前休息中，按繼續後接續倒數' : timer.status === 'finished' ? '辛苦了，準備迎接下一場議程' : state.next ? <>下一次提醒 <strong>{labels[state.next]}</strong><span> · {timeString(Math.max(0, threshold(state.next, config) - state.elapsed))} 後</span></> : '本場議程已完成'}</p>
        <div className="progress" aria-hidden="true"><div style={{ width: `${state.progress * 100}%` }}/></div>
        <div className="timer-actions"><button className="button primary start-btn" onClick={() => store.primary()} disabled={!store.canOperate}><Icon name={timer.status === 'running' ? 'pause' : timer.status === 'finished' ? 'arrow' : 'play'}/>{store.pending ? '正在同步…' : store.primaryLabel}</button><button className="button secondary" onClick={() => state.active ? setModal('reset') : store.action('reset')} disabled={timer.status === 'idle' || !store.canOperate}><Icon name="reset"/>重設</button></div>
      </section>
      <section className="milestones" aria-label="舉牌提醒時間"><div className="section-heading"><h2>舉牌提醒</h2><span>從按下開始起算</span></div><div className="milestone-grid">{(['fiveMinutes', 'twoMinutes', 'timeUp'] as ReminderKind[]).map((kind, i) => <article key={kind} className={`${state.next === kind ? 'next' : ''} ${timer.delivered.includes(kind) ? 'delivered' : ''}`}><div><span>0{i + 1}</span><Icon name={timer.delivered.includes(kind) ? 'check' : 'hand'} size={17}/></div><h3>{kind === 'fiveMinutes' ? '5 分鐘' : kind === 'twoMinutes' ? '2 分鐘' : '時間到'}</h3><p>第 {threshold(kind, config) / 60_000} 分鐘{timer.delivered.includes(kind) && ' · 已提醒'}</p></article>)}</div><p className="qa-note"><Icon name="coffee" size={17}/>{config.qaMinutes ? `第 ${config.totalMinutes - config.qaMinutes} 分鐘進入 Q&A · 第 ${config.totalMinutes} 分鐘提醒議程結束` : `未預留 Q&A · 第 ${config.totalMinutes} 分鐘提醒時間到`}</p></section>
      <section className="hall-board"><div className="section-heading"><h2><Icon name="grid" size={17}/>各廳即時狀態</h2>{store.board ? <button className="text-btn" onClick={() => setModal('add')} disabled={!store.canOperate}><Icon name="plus" size={14}/>新增議程廳</button> : <span>連線看板即可同步</span>}</div>
        {store.board ? <><div className="hall-grid">{store.halls.map(h => { const s = snapshot(h.timer, store.now); return <button key={h.id} className={`hall-card ${h.id === store.hallId ? 'current' : ''}`} onClick={() => store.selectHall(h.id)} aria-pressed={h.id === store.hallId}><div><strong>{h.name}</strong><span className={`hall-status ${!s.resting ? 'running' : ''}`}><span className="dot"/>{s.resting ? '休息中' : s.qa ? 'Q&A 中' : '計時中'}</span></div><p>{h.timer.config.title}</p><div className="hall-bottom"><span className={s.resting ? 'resting' : ''}>{s.resting ? <><Icon name="coffee" size={16}/>{h.timer.status === 'paused' ? `已暫停 · ${timeString(s.remaining)}` : h.timer.status === 'finished' ? '本場已完成' : '尚未開始'}</> : timeString(s.remaining)}</span><small>{h.id === store.hallId ? '目前負責' : '選擇此廳 →'}</small></div></button>; })}</div><p className="small muted board-footnote">只會收到「目前負責」議程廳的提醒。選擇其他廳不會停止原廳計時。</p></>
          : <button className="empty-board" onClick={() => setModal('connect')}><span className="empty-icon"><Icon name="grid" size={25}/></span><span><strong>讓每一廳，都在同一張看板上。</strong><small>分享看板代碼，各廳獨立操作、同步掌握現場。</small></span><Icon name="arrow"/></button>}
      </section>
      <footer><span><Icon name="sound" size={13}/>無提示音 · 提醒在本頁中央顯示</span><span>紀錄保存 7 天 <span className="footer-dot">·</span> Asia/Taipei</span></footer>
    </main>
    {store.toast && <div className="toast" role="status">{store.toast}</div>}
    {store.popup && <Reminder/>}
    {modal === 'connect' && <Connection close={close}/>}
    {modal === 'report' && <Reports close={close}/>}
    {modal === 'reset' && <Modal title="重設本廳計時？" close={close}><p className="muted">會清除「{hall.name}」目前的倒數，保留操作紀錄。其他廳不受影響。</p><div className="modal-actions"><button className="button secondary" onClick={close} autoFocus>取消</button><button className="button primary" onClick={() => { store.action('reset'); store.dismiss(); close(); }}>重設本廳</button></div></Modal>}
    {modal === 'leave' && <Modal title="離開多廳看板？" close={close}><p className="muted">各廳的計時會繼續，你可以用看板代碼重新加入。</p><div className="modal-actions"><button className="button secondary" onClick={close}>取消</button><button className="button primary" onClick={() => { store.leaveBoard(); close(); }}>離開看板</button></div></Modal>}
    {modal === 'add' && <Modal title="新增議程廳" close={close}><form onSubmit={e => { e.preventDefault(); try { store.addHall(newHall); setNewHall(''); close(); } catch (e) { store.message((e as Error).message); } }}><label className="field">你負責的議程廳<input required maxLength={64} placeholder="例如 B 廳、國際會議廳" value={newHall} onChange={e => setNewHall(e.target.value)} autoFocus/></label><p className="muted small">新增後會切換到此廳，其他廳的計時不受影響。</p><button className="button primary wide">新增並選擇此廳</button></form></Modal>}
  </div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
