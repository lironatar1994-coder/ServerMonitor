import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Gauge, Plus, Rocket, StickyNote, Trash2 } from 'lucide-react';
import { Empty, IconAction, Panel, Tabs } from './AnalyticsParts';
import { apiFetch, rangeQuery } from '../lib/api';
import { formatDateTime, formatNumber } from '../lib/format';
import { getSessionSnapshot } from '../lib/session';

// Google's Core Web Vitals thresholds (good / needs improvement), evaluated at p75.
const VITALS = [
  { id: 'lcp_ms', label: 'טעינת התוכן הראשי', short: 'LCP', good: 2500, poor: 4000, format: (v) => `${(v / 1000).toFixed(1)} s` },
  { id: 'inp_ms', label: 'תגובה ללחיצה', short: 'INP', good: 200, poor: 500, format: (v) => `${formatNumber(v)} ms` },
  { id: 'cls', label: 'יציבות העמוד', short: 'CLS', good: 0.1, poor: 0.25, format: (v) => v.toFixed(2) },
  { id: 'ttfb_ms', label: 'תשובת השרת', short: 'TTFB', good: 800, poor: 1800, format: (v) => `${formatNumber(v)} ms` }
];
const rating = (metric, value) => value == null ? null : value <= metric.good ? ['טוב', 'is-healthy'] : value <= metric.poor ? ['בינוני', 'is-attention'] : ['איטי', 'is-danger'];

const screens = { overall: 'הכול', mobile: 'נייד', tablet: 'טאבלט', desktop: 'מחשב', unknown: 'לא ידוע' };

function useReportAnchor(id, ready) {
  const { hash, key } = useLocation();
  const target = useRef(null);
  const seen = useRef(null);
  useEffect(() => {
    if (!ready || hash !== '#' + id || seen.current === key) return;
    const frame = requestAnimationFrame(() => {
      target.current?.scrollIntoView({ block: 'start' });
      seen.current = key;
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, id, key, ready]);
  return target;
}

export function SpeedPanel({ appId, range }) {
  const [report, setReport] = useState(null);
  const [choice, setChoice] = useState('overall');
  useEffect(() => {
    let alive = true;
    apiFetch(`/visitor-analytics/apps/${appId}/vitals?${rangeQuery(range)}`)
      .then(data => { if (alive) setReport({ appId, range, data }); })
      .catch(() => { if (alive) setReport({ appId, range, failed: true }); });
    return () => { alive = false; };
  }, [appId, range]);
  const current = report?.appId === appId && report?.range === range ? report : null;
  const target = useReportAnchor('speed', Boolean(current));
  const data = current?.data;
  const active = data?.[choice]?.samples ? choice : 'overall';
  const metrics = data?.[active];
  const tabs = Object.entries(screens).filter(([id]) => data?.[id]?.samples).map(([id, label]) => ({ id, label }));
  const pages = (active === 'overall' ? data?.page_devices : metrics?.pages) || [];
  return (
    <div id="speed" ref={target} className="report-anchor">
      <Panel title="מהירות אצל גולשים" hint="זמני טעינה בדפדפנים לפי רוחב המסך. האחוזון ה־75 לכל מדד מוצג בנפרד. טעינה איטית בעמוד מסומנת מעל 4 שניות עם 20 מדידות לפחות באותו גודל מסך. מדידות שזוהו כאוטומטיות או פנימיות סוננו." action={<Gauge aria-hidden="true" />}>
        {!current && <p className="status-line">טוען נתוני מהירות…</p>}
        {current?.failed && <p className="status-line is-attention">מדידות המהירות לא נטענו</p>}
        {data && !metrics?.samples && <Empty text="אין מדידות מהירות בטווח הזה" />}
        {metrics?.samples > 0 && <>
          <Tabs label="מהירות לפי גודל מסך" tabs={tabs} value={active} onChange={setChoice} />
          <dl className="vitals-grid">
            {VITALS.map(metric => {
              const value = metrics[metric.id];
              const count = metrics[metric.id + '_samples'];
              const [label, tone] = rating(metric, value) || ['—', ''];
              return (
                <div key={metric.id}>
                  <dt>{metric.label} <bdi dir="ltr">{metric.short}</bdi></dt>
                  <dd><bdi dir="ltr">{value == null ? '—' : metric.format(value)}</bdi> {value != null && <small className={tone}>{label}</small>}</dd>
                  <dd className="metric-sample">{count ? `${formatNumber(count)} מדידות${count < 20 ? ' · מדגם קטן' : ''}` : 'לא נמדד'}</dd>
                </div>
              );
            })}
          </dl>
          <p className="status-line">מדידה אחרונה בטווח · {formatDateTime(metrics.last_sample || data.last_sample)}</p>
          {pages.length > 0 && <details className="monitor-fold" open={pages.some(row => row.slow)}>
            <summary><strong>זמן טעינה לפי עמוד</strong><span>מ־3 מדידות בגודל מסך</span></summary>
            {pages.map(row => (
              <div className="monitor-entry" key={JSON.stringify([row.path, row.device])}>
                <span><bdi dir="auto">{row.path}</bdi><small>{screens[row.device]} · {row.samples} מדידות{row.samples < 20 && ' · מדגם קטן'}</small></span>
                <b className={row.slow ? 'is-attention' : ''}>{row.slow && 'איטי · '}<bdi dir="ltr">{VITALS[0].format(row.lcp_ms)}</bdi></b>
              </div>
            ))}
          </details>}
        </>}
      </Panel>
    </div>
  );
}

export function NotFoundPanel({ appId, range }) {
  const [report, setReport] = useState(null);
  useEffect(() => {
    let alive = true;
    apiFetch(`/visitor-analytics/apps/${appId}/not-found?${rangeQuery(range)}`)
      .then((value) => alive && setReport({ appId, range, pages: value.pages }))
      .catch(() => alive && setReport({ appId, range, failed: true }));
    return () => { alive = false; };
  }, [appId, range]);
  const current = report?.appId === appId && report?.range === range ? report : null;
  const pages = current?.pages;
  const target = useReportAnchor('missing', Boolean(current));
  return (
    <div id="missing" ref={target} className="report-anchor"><Panel title="עמודים שלא נמצאו (404)" hint="כתובות שהחזירו שגיאת 404 בבקשות שלא זוהו כאוטומטיות. המקור האחרון הוא הקישור המפנה האחרון שנרשם, אם ידוע." bleed>
      {pages?.length ? (
        <ul className="backup-list">
          {pages.map((row) => (
            <li key={row.path}><div className="backup-row">
              <span><b dir="ltr">{row.path}</b><small dir="ltr">{row.referrer || 'ללא מקור'}</small></span>
              <span>{formatNumber(row.visitors)} מבקרים משוערים</span>
              <span className="muted">{formatDateTime(row.last_seen)}</span>
            </div></li>
          ))}
        </ul>
      ) : <Empty text={current?.failed ? 'לא ניתן לטעון את דוח העמודים החסרים' : pages ? 'אין עמודים חסרים בטווח הזה' : 'טוען…'} />}
    </Panel></div>
  );
}

/** Uncaught script errors reported by visitors' browsers, most frequent first. */
export function ScriptErrorsPanel({ appId, range }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    apiFetch(`/visitor-analytics/apps/${appId}/js-errors?${rangeQuery(range)}`)
      .then((value) => alive && setData(value))
      .catch(() => alive && setData({ total: 0, errors: [], failed: true }));
    return () => { alive = false; };
  }, [appId, range]);
  return (
    <Panel title="שגיאות בדפדפן" hint="שגיאות JavaScript שקרו אצל גולשים בסקריפטים של האתר עצמו: סוג, הודעה ועמוד בלבד, בלי פרטים אישיים. נאסף באתרים עם תג המדידה של המוניטור; Seder ו־PDF Studio מודדים בעצמם ואינם נכללים." bleed
      action={data?.total ? <span className="muted">{formatNumber(data.total)} מקרים</span> : null}>
      {data?.errors?.length ? (
        <ul className="backup-list">
          {data.errors.map((row) => (
            <li key={row.signature}><div className="backup-row">
              <span><b dir="ltr">{row.name}: {row.message}</b>
                <small dir="ltr">{row.top_path}{row.pages > 1 ? ` +${row.pages - 1}` : ''}{row.source ? ` · ${row.source}${row.line ? `:${row.line}` : ''}` : ''}</small></span>
              <span>{formatNumber(row.count)}</span>
              <span className="muted">{formatDateTime(row.last_seen)}</span>
            </div></li>
          ))}
        </ul>
      ) : <Empty text={!data ? 'טוען…' : data.failed ? 'לא ניתן לטעון שגיאות' : 'לא נרשמו שגיאות בטווח הזה'} />}
    </Panel>
  );
}

/** Notes and runtime starts on the chart's period; editors add notes, authors and owners remove them. */
export function ChartNotes({ appId = null, range, onMarks }) {
  const [data, setData] = useState({ notes: [], deploys: [] });
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const user = getSessionSnapshot();
  const canWrite = ['owner', 'editor'].includes(user?.role) && !user?.service;
  const load = useCallback(async () => {
    try {
      const value = await apiFetch(`/visitor-analytics/annotations?${rangeQuery(range)}${appId ? `&app_id=${appId}` : ''}`);
      setData(value);
      onMarks?.([...value.notes.map((n) => ({ at: n.at, kind: 'note', label: n.text })),
        ...value.deploys.map((d) => ({ at: d.at, kind: 'deploy', label: `הופעל מחדש: ${d.name}` }))]);
    } catch { /* the chart stays usable without marks */ }
  }, [appId, range, onMarks]);
  useEffect(() => { const timer = setTimeout(load, 0); return () => clearTimeout(timer); }, [load]);
  const save = async (event) => {
    event.preventDefault();
    try {
      await apiFetch('/visitor-analytics/annotations', { method: 'POST', body: JSON.stringify({ text, app_id: appId }) });
      setText(''); setAdding(false); setError(''); load();
    } catch (e) { setError(e.message); }
  };
  const remove = async (id) => {
    try { await apiFetch(`/visitor-analytics/annotations/${id}`, { method: 'DELETE' }); load(); }
    catch (e) { setError(e.message); }
  };
  const items = [...data.notes.map((n) => ({ ...n, kind: 'note' })), ...data.deploys.map((d) => ({ ...d, kind: 'deploy', text: d.name }))]
    .sort((a, b) => b.at.localeCompare(a.at));
  return (
    <div className="chart-notes">
      {items.length > 0 && (
        <ul>
          {items.slice(0, expanded ? items.length : 2).map((item) => (
            <li key={`${item.kind}-${item.id || item.app_id}-${item.at}`}>
              {item.kind === 'note' ? <StickyNote aria-label="הערה" /> : <Rocket aria-label="הפעלה מחדש או פריסה" />}
              <time>{formatDateTime(item.at)}</time>
              <span>{item.kind === 'deploy' ? `הופעל מחדש: ${item.text}` : item.text}</span>
              {item.kind === 'note' && <small>{item.author}{item.app_id == null && appId ? ' · כל האתרים' : ''}</small>}
              {item.kind === 'note' && (user?.role === 'owner' || item.author === user?.username) && !user?.service && (
                <IconAction icon={Trash2} label={`מחיקת ההערה "${item.text}"`} onClick={() => remove(item.id)} />
              )}
            </li>
          ))}
        </ul>
      )}
      {items.length > 2 && <button type="button" className="chart-notes__toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? 'הצגת האחרונים' : `עוד ${formatNumber(items.length - 2)} אירועים`}
      </button>}
      {canWrite && (adding ? (
        <form onSubmit={save} className="chart-notes__form">
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={200} required autoFocus placeholder="מה השתנה? למשל: קמפיין חדש עלה" aria-label="טקסט ההערה" />
          <button className="btn btn--primary" disabled={!text.trim()}>שמירה</button>
          <button type="button" className="btn" onClick={() => { setAdding(false); setText(''); }}>ביטול</button>
        </form>
      ) : (
        <button type="button" className="btn chart-notes__add" onClick={() => setAdding(true)}><Plus aria-hidden="true" /> הערה על הגרף</button>
      ))}
      {error && <p className="status-line is-attention" role="alert">{error}</p>}
    </div>
  );
}
