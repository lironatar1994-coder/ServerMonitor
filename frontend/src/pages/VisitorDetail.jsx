import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Gamepad2, MousePointerClick, ArrowDownToLine, ChartNoAxesCombined, Link2, ChevronLeft, ChevronRight, ExternalLink, Eye, Activity, Globe, MapPin, MonitorSmartphone, PanelsTopLeft, Search, Users, X } from 'lucide-react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { apiFetch, rangeQuery } from '../lib/api';
import { useRange } from '../lib/useRange';
import { DataState, Empty, Panel, PageHead, RangePicker, RankedList, Stat, StatRow, Tabs } from '../components/AnalyticsParts';
import GiftProgress from '../components/GiftProgress';
import BestPresentClicks from '../components/BestPresentClicks';
import ProductAnalytics from '../components/ProductAnalytics';
import AlenuJourney from '../components/AlenuJourney';
import GameLog from '../components/GameLog';
import TrackingStatus from '../components/TrackingStatus';
import PageInsights from '../components/PageInsights';
import TrafficChart from '../components/TrafficChart';
import SiteSwitcher from '../components/SiteSwitcher';
import SiteLink from '../components/SiteLink';
import BrowserVisitors, { ConnectionHistory } from '../components/BrowserVisitors';
import { ChartNotes, NotFoundPanel, ScriptErrorsPanel, SpeedPanel } from '../components/SiteInsights';
import { LinksPanel, SourcesPanel } from '../components/TrafficSources';
import { previousRange, rangeSearch } from '../lib/dailyCheck';
import { pageName } from '../lib/analyticsLabels';
import { formatDateTime, formatNumber } from '../lib/format';

import { CONNECTION_HINT as CANDIDATE_HINT, PAGE_HINT as PAGE_VIEW_HINT } from '../lib/analyticsLabels';

const BREAKDOWN_TABS = [
  { id: 'locations', label: 'מיקומים' },
  { id: 'referrers', label: 'מקורות' },
  { id: 'devices', label: 'מכשירים' }
];

const BREAKDOWN_META = {
  pages: { color: 'forest', empty: 'אין צפיות בעמודים' },
  locations: { color: 'ochre', empty: 'אין נתוני מיקום' },
  referrers: { color: 'forest', empty: 'רוב הכניסות ישירות' },
  devices: { color: 'forest', empty: 'אין נתוני מכשיר' },
  statuses: { color: 'ochre', empty: 'אין נתוני תגובה' }
};

// `diagnostics` renders the per-connection measurement view on its own route.
const VisitorDetail = ({ diagnostics = false }) => {
  const { id } = useParams();
  const [marks, setMarks] = useState([]);
  const { days, custom, setDays, setCustom, resolveRange } = useRange(1);
  const [data, setData] = useState(null);
  const [visitors, setVisitors] = useState({ visitors: [], total: 0, page: 1, limit: 25 });
  const [engagement, setEngagement] = useState(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [tableLoading, setTableLoading] = useState(false);
  const [error, setError] = useState('');
  const [tableError, setTableError] = useState('');
  const [engagementError, setEngagementError] = useState('');
  const [breakdown, setBreakdown] = useState('locations');
  const [selectedIp, setSelectedIp] = useState(null);
  const [query, setQuery] = useSearchParams();
  const selectedPath = query.get('page');
  const isGame = data?.app?.name === 'SHAY';
  const view = selectedPath ? 'pages' : query.get('visitor') ? 'visitors' : query.get('view') || (isGame ? 'game' : 'overview');
  const origin = useRef(null);
  const originPath = useRef(selectedPath);
  const wasOpen = useRef(false);
  const [previous, setPrevious] = useState(null);
  const [comparisonError, setComparisonError] = useState('');
  const sequence = useRef(0);
  const visitorSequence = useRef(0);
  const setSelectedPath = (path, trigger) => {
    if (trigger) { origin.current = trigger; originPath.current = path; }
    const next = new URLSearchParams(query);
    if (path) {
      const range = data?.range || resolveRange();
      next.set('from', range.from); next.set('to', range.to);
      next.set('page', path); next.set('view', 'pages');
    }
    else { next.delete('page'); next.set('view', 'pages'); }
    setQuery(next, { replace: !trigger });
  };
  useLayoutEffect(() => {
    if (!selectedPath && wasOpen.current) {
      const row = origin.current?.isConnected ? origin.current : document.querySelector(`[data-page-path="${CSS.escape(originPath.current || wasOpen.current)}"]`);
      (row || document.querySelector('.workspace-tabs button'))?.focus({ preventScroll: true });
    }
    wasOpen.current = selectedPath;
  }, [selectedPath]);

  const fetchAnalytics = useCallback(async () => {
    setLoading(true);
    const seq = ++sequence.current;
    try {
      const range = resolveRange();
      const query = rangeQuery(range);
      const [analytics, productEngagement, prior] = await Promise.all([
        apiFetch(`/visitor-analytics/apps/${id}?${query}`),
        apiFetch(`/visitor-analytics/apps/${id}/engagement?${query}`).catch(error => ({ error: error.message })),
        apiFetch(`/visitor-analytics/apps/${id}?${rangeQuery(previousRange(range))}&projection=browser`).catch(error => ({ error: error.message }))
      ]);
      if (seq !== sequence.current) return;
      setPrevious(prior.error ? null : prior);
      setComparisonError(prior.error || '');
      setData(analytics);
      setEngagement(productEngagement.error ? null : productEngagement);
      setEngagementError(productEngagement.error || '');
      setError('');
    } catch (fetchError) {
      if (seq === sequence.current) setError(fetchError.message);
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  }, [id, resolveRange]);

  const fetchVisitors = useCallback(async () => {
    if (!diagnostics) return;
    setTableLoading(true);
    const seq = ++visitorSequence.current;
    try {
      const query = `${rangeQuery(resolveRange())}&page=${page}&limit=25&search=${encodeURIComponent(search)}`;
      const result = await apiFetch(`/visitor-analytics/apps/${id}/visitors?${query}`);
      if (seq !== visitorSequence.current) return;
      setVisitors(result);
      setTableError('');
    } catch (error) { if (seq === visitorSequence.current) setTableError(error.message); }
    finally { if (seq === visitorSequence.current) setTableLoading(false); }
  }, [id, page, search, resolveRange, diagnostics]);

  useEffect(() => {
    const timeout = window.setTimeout(fetchAnalytics, 0);
    return () => { window.clearTimeout(timeout); /* Invalidate requests from the previous route/range. */
      // eslint-disable-next-line react-hooks/exhaustive-deps
      sequence.current++; };
  }, [fetchAnalytics]);

  useEffect(() => {
    const requests = visitorSequence;
    const timeout = window.setTimeout(fetchVisitors, 250);
    return () => { window.clearTimeout(timeout); requests.current++; };
  }, [fetchVisitors]);

  const handleOpenVisitor = ip => setSelectedIp(ip);

  const summary = data?.summary || {};
  const showScroll = data?.app?.name === 'BestPresent English';
  const pageCount = Math.max(1, Math.ceil((visitors.total || 0) / (visitors.limit || 25)));
  const breakdownMeta = BREAKDOWN_META[breakdown];

  return (
    <div className="page page--visitor-detail">
      <PageHead
        title={diagnostics ? 'אבחון מדידה' : data?.app?.name || 'אתר'}
        meta={
          <>
            {diagnostics
              ? <Link className="crumb" to={`/visitors/${id}${rangeSearch(data?.range || resolveRange())}`}><ChevronRight aria-hidden="true" /> {data?.app?.name || 'אתר'}</Link>
              : <Link className="crumb" to={`/visitors${rangeSearch(data?.range || resolveRange())}`}><ChevronRight aria-hidden="true" /> אתרים</Link>}
            {data?.app && (
              <span className={`chip ${data.app.status === 'online' ? 'is-online' : 'is-offline'}`}>
                {data.app.status === 'online' ? 'זמין' : data.app.status === 'unknown' ? 'לא נבדק' : 'לא זמין'}
              </span>
            )}
            {data?.app?.url && (
              <SiteLink className="icon-btn" href={data.app.url} aria-label="פתיחת האתר" title="פתיחת האתר (ביקור פנימי, לא נספר)"><ExternalLink aria-hidden="true" /></SiteLink>
            )}
          </>
        }
      >
        {!diagnostics && <SiteSwitcher currentId={id} range={data?.range || resolveRange()} />}
        {!diagnostics && <Link className="btn" to={`/visitors/${id}/diagnostics${rangeSearch(data?.range || resolveRange())}`}>אבחון מדידה</Link>}
        <RangePicker
          updatedAt={data?.generated_at}
          range={custom}
          days={days}
          customActive={Boolean(custom)}
          onChange={(value) => { setDays(value); setPage(1); }}
          onCustom={(value) => { setCustom(value); setPage(1); }}
          loading={loading}
          onRefresh={() => { fetchAnalytics(); fetchVisitors(); }}
        />
      </PageHead>

      <DataState loading={loading && !data} error={error} onRetry={fetchAnalytics}>
        {!diagnostics && <>
        <TrackingStatus health={data?.tracking_health} site={data?.app?.name} />
        {data?.app?.status && data.app.status !== 'online' && <div className="attention-list"><Link to={`/services/${id}`}>{data.app.status === 'unknown' ? 'זמינות האתר טרם נבדקה' : 'האתר לא זמין בבדיקה האחרונה'} <ChevronLeft aria-hidden="true" /></Link></div>}
        {view !== 'game' && <StatRow>
          <Stat icon={Users} label="מבקרים משוערים" value={summary.browser_signal_visitors} previous={data?.comparison?.previous?.browser_signal_visitors} tone="forest" />
          <Stat icon={Activity} label="ביקורים" value={summary.browser_signal_sessions} previous={data?.comparison?.previous?.browser_signal_sessions} hint="ביקורים שנמדדו בדפדפן. אחרי 30 דקות ללא פתיחת עמוד שנמדדה מתחיל ביקור חדש. זהו אומדן לפי המדידה הזמינה." />
          <Stat icon={Eye} label="צפיות" value={summary.browser_signal_page_views} previous={data?.comparison?.previous?.browser_signal_page_views} />
        </StatRow>}
        <div className="workspace-tabs"><Tabs label="תצוגת אתר" tabs={[...(isGame ? [{ id: 'game', label: 'משחקים', icon: Gamepad2 }] : []), { id: 'overview', label: 'סקירה', icon: ChartNoAxesCombined }, { id: 'visitors', label: 'מבקרים', icon: Users }, ...(showScroll ? [{ id: 'scroll', label: 'גלילה', icon: ArrowDownToLine }, { id: 'clicks', label: 'לחיצות', icon: MousePointerClick }, { id: 'progress', label: 'תהליך היצירה', icon: Activity }] : []), { id: 'pages', label: 'עמודים', icon: PanelsTopLeft }, { id: 'sources', label: 'מקורות', icon: Link2 }, { id: 'audience', label: 'קהל', icon: Globe }]} value={view} onChange={value => { const next = new URLSearchParams(query); next.set('view', value); next.delete('page'); next.delete('visitor'); next.delete('player'); setQuery(next); }} /></div>
        {view === 'game' && isGame && data?.range && <GameLog appId={id} range={data.range} />}
        {view === 'visitors' && data?.range && <BrowserVisitors key={`${id}:${data.range.from}:${data.range.to}`} appId={id} appName={data.app?.name} range={data.range} />}
        {view === 'scroll' && showScroll && (
          <div className="workspace-tabs">
            <Link className="btn" to={`/services/${id}`}>יצירת מתנות ופרסומים ב־7 הימים האחרונים</Link>
          </div>
        )}
        {['scroll', 'clicks', 'progress'].includes(view) && showScroll && (
          engagementError
            ? <div className="banner banner--error" role="alert">נתוני השימוש לא נטענו. <button className="btn" onClick={fetchAnalytics}>ניסיון נוסף</button></div>
            : view === 'progress' ? <GiftProgress report={engagement?.giftProgress} />
            : view === 'clicks' ? <BestPresentClicks rows={engagement?.clicks} />
            : <ProductAnalytics engagement={engagement || {}} mode="scroll" appName={data.app.name} />
        )}
        {view === 'overview' && <>
          {data?.app?.name === 'Alenu' && data.range && <AlenuJourney key={`${id}:${data.range.from}:${data.range.to}:${data.generated_at}`} appId={id} range={data.range} />}
          {!summary.browser_signal_page_views && <p className="status-line is-attention">לא נמדדה פעילות בטווח הזה.</p>}
          <TrafficChart data={data} previous={previous} comparisonError={comparisonError} marks={marks} />
          {data?.range && <ChartNotes appId={Number(id)} range={data.range} onMarks={setMarks} />}
          <Panel title="עמודים מובילים" hint={`הספירה לפי פתיחות עמודים שנרשמו בשרת, ולכן עשויה להיות גבוהה מהצפיות שנמדדו בדפדפן. ${PAGE_VIEW_HINT}`}><RankedList items={data?.pages} max={5} onSelect={setSelectedPath} labelFor={value => pageName(value, data?.app?.name)} /></Panel>
          {data?.range && <SpeedPanel appId={id} range={data.range} />}
        </>}
        {view === 'sources' && data?.range && <>
          <SourcesPanel appId={id} range={data.range} />
          <LinksPanel appId={Number(id)} siteUrl={data.app?.url} />
        </>}
        {view === 'audience' && <Panel title="קהל ואתרים מפנים לפי השרת" hint="פילוח לפי פתיחות עמודים שנרשמו בשרת; מיקום משוער לפי כתובת רשת. נתוני מיקום: DB-IP City Lite, מיקום משוער בלבד." action={<Tabs tabs={BREAKDOWN_TABS} value={breakdown} onChange={setBreakdown} />}>{breakdown === 'locations' && data?.measurement?.city_available === false ? <Empty text="נתוני עיר אינם זמינים: בסיס נתוני המיקום אינו מותקן בשרת." /> : <RankedList items={data?.[breakdown]} color={breakdownMeta.color} empty={breakdownMeta.empty} />}<p className="status-line"><a href="https://db-ip.com" target="_blank" rel="noreferrer">IP Geolocation by DB-IP</a> · מיקום משוער</p></Panel>}
        {view === 'pages' && <>
        <div className={`page-explorer ${selectedPath ? 'has-selection' : ''}`}>
          <Panel title="עמודים שנצפו" hint={PAGE_VIEW_HINT}>
            <RankedList items={data?.pages} onSelect={setSelectedPath} selected={selectedPath} labelFor={value => pageName(value, data?.app?.name)} />
          </Panel>
          {selectedPath && data?.app && <PageInsights key={`${id}:${selectedPath}:${days}:${custom?.from}`} app={data.app} path={selectedPath} resolveRange={resolveRange} onClose={() => setSelectedPath(null)} onSelect={setSelectedPath} />}
        </div>
        {data?.range && <NotFoundPanel appId={id} range={data.range} />}
        {data?.range && <ScriptErrorsPanel appId={id} range={data.range} />}
        {!showScroll && <details className="measurement-details"><summary>מעורבות</summary>
        {engagementError && <div className="banner banner--error" role="alert">מדידת השימוש לא נטענה. {engagementError}<button className="btn" onClick={fetchAnalytics}>ניסיון נוסף</button></div>}
        {(data?.app?.name === 'PDF Studio' || data?.app?.name === 'LA webs' || data?.app?.name === 'Miryam Zelig' || data?.app?.name === 'Seder' || data?.app?.name === 'Alenu' || data?.app?.name === 'Alenu Miluim' || Boolean(engagement?.engagement_samples) || Boolean(engagement?.product?.summary?.sessions)) && (
          <ProductAnalytics engagement={engagement || {}} mode={data?.app?.name === 'PDF Studio' ? 'product' : 'site'} appName={data?.app?.name || ''} />
        )}
        </details>}

        </>}
        </>}
        {diagnostics && <>
        {summary.internal_browser_signals > 0 && <p className="status-line">{formatNumber(summary.internal_browser_signals)} אותות דפדפן מהרשתות של המחשבים שלך סומנו כפנימיים ואינם נכללים בספירה.</p>}
        {summary.pending_browser_signals > 0 && <p className="status-line is-attention">{formatNumber(summary.pending_browser_signals)} אותות דפדפן מרשתות אירוח ממתינים לאינטראקציה ואינם נכללים בספירת המבקרים.</p>}
        <StatRow>
          <Stat label="כתובות רשת שונות" value={summary.unique_candidates} previous={data?.comparison?.previous?.unique_candidates} hint={CANDIDATE_HINT} />
          <Stat label="פתיחות עמודים לפי השרת" value={summary.page_views} previous={data?.comparison?.previous?.page_views} hint={PAGE_VIEW_HINT} />
          <Stat label="בקשות אוטומטיות שסוננו" value={summary.bot_requests} />
        </StatRow>
        <Panel title="תגובות שרת"><RankedList items={data?.statuses} /></Panel>
        <Panel
          title="פעילות לפי חיבור"
          hint="היסטוריה לפי כתובת רשת. אותה כתובת יכולה לשמש כמה אנשים; דפדפנים חוזרים מופיעים בלשונית מבקרים."
          action={
            <div className="search">
              <Search aria-hidden="true" />
              <input
                dir="auto"
                value={search}
                onChange={(event) => { setSearch(event.target.value); setPage(1); }}
                placeholder="IP, עמוד או עיר"
                aria-label="חיפוש מבקר"
              />
              {search && <button type="button" onClick={() => { setSearch(''); setPage(1); }} aria-label="ניקוי חיפוש"><X aria-hidden="true" /></button>}
            </div>
          }
          bleed
        >
          <div className={`table-wrap ${tableLoading ? 'is-busy' : ''}`}>
            {tableError && <div className="banner banner--error" role="alert">{tableError}<button className="btn" onClick={fetchVisitors}>ניסיון נוסף</button></div>}
            <table className="data-table">
              <thead>
                <tr><th>מבקר</th><th>מיקום ומכשיר</th><th>צפיות</th><th>לאחרונה</th><th>עמוד אחרון</th></tr>
              </thead>
              <tbody>
                {visitors.visitors.map((visitor) => (
                  <tr key={visitor.ip}>
                    <td><button className="connection-open" onClick={() => handleOpenVisitor(visitor.ip)}><bdi>{visitor.ip}</bdi><span>פרטים והיסטוריה <ChevronLeft aria-hidden="true" /></span></button></td>
                    <td>
                      <span><MapPin aria-hidden="true" /> {visitor.city || visitor.region || 'לא ידוע'}</span>
                      <small><MonitorSmartphone aria-hidden="true" /> {visitor.device_type || 'לא ידוע'}</small>
                    </td>
                    <td><strong>{formatNumber(visitor.requests)}</strong></td>
                    <td>{formatDateTime(visitor.last_seen)}</td>
                    <td dir="ltr" className="is-path">{visitor.latest_path || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <ul className="record-list">
              {visitors.visitors.map((visitor) => (
                <li key={visitor.ip}>
                  <button type="button" onClick={() => handleOpenVisitor(visitor.ip)}>
                    <span className="record-list__top"><b dir="ltr">{visitor.ip}</b><strong>{formatNumber(visitor.requests)}</strong></span>
                    <small>{[visitor.city || visitor.region, visitor.device_type].filter(Boolean).join(' · ') || 'לא ידוע'} · {formatDateTime(visitor.last_seen)}</small>
                    <em dir="ltr">{visitor.latest_path || '—'}</em>
                    <span className="connection-open__label">פרטים והיסטוריה <ChevronLeft aria-hidden="true" /></span>
                  </button>
                </li>
              ))}
            </ul>

            {tableLoading && <p role="status" className="status-line">טוען חיבורים…</p>}
            {!tableError && !tableLoading && !visitors.visitors.length && <Empty text={search ? 'אין תוצאות לחיפוש הזה' : 'אין חיבורים שנמדדו בטווח הזה'} />}
          </div>

          {pageCount > 1 && (
            <div className="pagination">
              <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="עמוד קודם"><ChevronRight aria-hidden="true" /></button>
              <span>{page} / {pageCount} · {formatNumber(visitors.total)} כתובות רשת שונות</span>
              <button type="button" disabled={page >= pageCount} onClick={() => setPage(page + 1)} aria-label="עמוד הבא"><ChevronLeft aria-hidden="true" /></button>
            </div>
          )}
        </Panel>
        </>}
      </DataState>

      {selectedIp && (
        <ConnectionHistory key={`${id}:${selectedIp}:${data?.range?.from}:${data?.range?.to}`} appId={id} ip={selectedIp} range={data?.range || resolveRange()} onClose={() => setSelectedIp(null)} />
      )}
      {view !== 'audience' && <p className="status-line"><a href="https://db-ip.com" target="_blank" rel="noreferrer">IP Geolocation by DB-IP</a> · מיקום משוער לפי הרשת</p>}
    </div>
  );
};

export default VisitorDetail;
