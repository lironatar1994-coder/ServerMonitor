import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownUp,
  ChevronLeft,
  ExternalLink,
  CircleCheck,
  CircleHelp,
  Eye,
  Activity,
  Search,
  TriangleAlert,
  Users,
} from "lucide-react";
import { Link } from "react-router-dom";
import { apiFetch, rangeQuery } from "../lib/api";
import { useRange } from "../lib/useRange";
import {
  Change,
  DataState,
  Empty,
  Panel,
  PageHead,
  RangePicker,
  RankedList,
  Stat,
  StatRow,
  Tabs,
} from "../components/AnalyticsParts";
import { formatAgo, formatDateTime, formatNumber } from "../lib/format";
import TrackingStatus from "../components/TrackingStatus";
import DailyBrief from "../components/DailyBrief";
import SiteLink from "../components/SiteLink";
import { ChartNotes } from "../components/SiteInsights";
import TrafficChart from "../components/TrafficChart";
import { previousRange, rangeSearch } from "../lib/dailyCheck";
import { VISITOR_HINT, CONNECTION_HINT } from "../lib/analyticsLabels";
import { useVisiblePolling } from "../lib/useVisiblePolling";

const siteLocation = (value) => {
  try {
    const u = new URL(value);
    return u.hostname + (u.pathname === "/" ? "" : u.pathname);
  } catch {
    return "";
  }
};
const SORT_KEY = "vee-monitor.site-sort";
const VisitorOverview = () => {
  const { days, custom, setDays, setCustom, resolveRange } = useRange(1);
  const [data, setData] = useState(null),
    [previous, setPrevious] = useState(null);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [comparisonError, setComparisonError] = useState(""),
    [healthError, setHealthError] = useState("");
  const [apps, setApps] = useState([]),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all");
  const [sort, setSort] = useState(() => {
    try {
      return localStorage.getItem(SORT_KEY) || "activity";
    } catch {
      return "activity";
    }
  });
  const [breakdown, setBreakdown] = useState("pages");
  const [showIdle, setShowIdle] = useState(false);
  const [marks, setMarks] = useState([]);
  const [brief, setBrief] = useState(null);
  const request = useRef(0);
  const fetchAnalytics = useCallback(
    async (quiet = false) => {
      const seq = ++request.current;
      if (!quiet) setLoading(true);
      const range = resolveRange();
      const results = await Promise.allSettled([
        apiFetch(`/visitor-analytics/overview?${rangeQuery(range)}`),
        apiFetch(
          `/visitor-analytics/overview?${rangeQuery(previousRange(range))}&projection=browser`,
        ),
        apiFetch("/apps"),
        apiFetch("/visitor-analytics/daily-brief"),
      ]);
      if (seq !== request.current) return;
      if (results[0].status === "fulfilled") {
        setData(results[0].value);
        setError("");
      } else setError(results[0].reason.message);
      setPrevious(results[1].status === "fulfilled" ? results[1].value : null);
      setComparisonError(
        results[1].status === "rejected" ? results[1].reason.message : "",
      );
      setApps(results[2].status === "fulfilled" ? results[2].value : []);
      setBrief(results[3].status === "fulfilled" ? results[3].value : { failed: true });
      setHealthError(
        results[2].status === "rejected" ? "בדיקות זמינות האתרים לא נטענו" : "",
      );
      setLoading(false);
    },
    [resolveRange],
  );
  useVisiblePolling(fetchAnalytics, 30000);
  useEffect(() => {
    return () => {
      /* Invalidate requests from the previous route/range. */
      // eslint-disable-next-line react-hooks/exhaustive-deps
      request.current++;
    };
  }, [fetchAnalytics]);
  const sites = useMemo(() => {
    const before = new Map((previous?.sites || []).map((s) => [s.app_id, s]));
    return (data?.sites || [])
      .filter((s) =>
        `${s.name} ${s.url}`
          .toLowerCase()
          .includes(search.toLowerCase().trim()),
      )
      .filter(
        (s) =>
          filter === "all" ||
          (filter === "active" && Number(s.browser_signal_sessions) > 0) ||
          (filter === "attention" &&
            apps.find((a) => a.id === s.app_id)?.status !== "online"),
      )
      .map((s) => ({
        ...s,
        previous: before.get(s.app_id)?.browser_signal_sessions,
        health: apps.find((a) => a.id === s.app_id),
      }))
      .sort((a, b) =>
        sort === "name"
          ? a.name.localeCompare(b.name, "he")
          : sort === "change"
            ? Number(a.previous == null) - Number(b.previous == null) ||
              (a.previous != null && b.previous != null
                ? Math.abs(b.browser_signal_sessions - b.previous) -
                  Math.abs(a.browser_signal_sessions - a.previous)
                : 0)
            : b.browser_signal_sessions - a.browser_signal_sessions ||
              b.browser_signal_page_views - a.browser_signal_page_views,
      );
  }, [data, previous, apps, search, sort, filter]);
  const failures = apps.filter(
    (app) => app.analytics_enabled && app.status !== "online",
  );
  // Sites without activity or issues fold under one row so the active ones stay in view.
  const foldIdle = filter === "all" && !search.trim() && sort !== "name";
  const isIdle = (site) =>
    site.url !== "https://bestpresent.gift/" &&
    !Number(site.browser_signal_sessions) &&
    !Number(site.previous) &&
    site.health?.status === "online";
  const idleCount = foldIdle ? sites.filter(isIdle).length : 0;
  const visibleSites =
    foldIdle && !showIdle && idleCount > 1
      ? sites.filter((site) => !isIdle(site))
      : sites;
  const trackingIssue =
    data?.tracking_health && data.tracking_health.status !== "ok";
  const peakSessions = Math.max(
    1,
    ...(data?.sites || []).map(
      (site) => Number(site.browser_signal_sessions) || 0,
    ),
  );
  const summary = data?.summary || {},
    before = data?.comparison?.previous || {};
  const destination = (id) =>
    `/visitors/${id}${rangeSearch(data?.range || resolveRange())}`;
  return (
    <div className="page page--visitors">
      <PageHead
        title="אתרים"
        meta={data ? <span>{data.sites.length} אתרים רשומים</span> : null}
      >
        <RangePicker
          days={days}
          customActive={Boolean(custom)}
          range={custom}
          onChange={setDays}
          onCustom={setCustom}
          loading={loading}
          onRefresh={() => fetchAnalytics()}
          updatedAt={data?.generated_at}
        />
      </PageHead>
      <DataState
        loading={loading && !data}
        error={error}
        onRetry={() => fetchAnalytics()}
      >
        {failures.length > 0 && (
          <div className="attention-list" role="alert">
            <b>לא זמין</b>
            {failures.map((app) => (
              <Link key={app.id} to={`/services/${app.id}`}>
                {app.name} ·{" "}
                {app.status === "unknown" ? "לא נבדק" : "לא זמין"}
                <ChevronLeft aria-hidden="true" />
              </Link>
            ))}
          </div>
        )}
        {healthError && (
          <p className="status-line is-attention" role="status">
            {healthError}
          </p>
        )}
        {(trackingIssue || !failures.length) && (
          <TrackingStatus health={data?.tracking_health} />
        )}
        <StatRow>
          <Stat
            icon={Users}
            label="מבקרים משוערים"
            value={summary.browser_signal_visitors}
            previous={before.browser_signal_visitors}
          />
          <Stat
            icon={Activity}
            label="ביקורים"
            value={summary.browser_signal_sessions}
            previous={before.browser_signal_sessions}
          />
          <Stat
            icon={Eye}
            label="צפיות"
            value={summary.browser_signal_page_views}
            previous={before.browser_signal_page_views}
          />
        </StatRow>
        <DailyBrief report={brief} />
        <Panel
          title="פעילות אתרים"
          hint={`${VISITOR_HINT} הפס מציג ביקורים ביחס לאתר עם הכי הרבה ביקורים בטווח, ללא שינוי בקנה המידה בחיפוש. ביקורים כוללים חזרה לאתר; צפיות הן פתיחות עמודים שנמדדו. סימן אזהרה ליד השינוי מציין מדגם קטן או חוסר מדידה. אין קודמים פירושו שלא נמדדה פעילות בתקופה הקודמת.`}
          className="comparison-panel"
          action={
            <>
              <Tabs
                label="סינון אתרים"
                tabs={[
                  { id: "all", label: "הכול" },
                  { id: "active", label: "עם פעילות" },
                  { id: "attention", label: "לבדיקה" },
                ]}
                value={filter}
                onChange={setFilter}
              />
              <label className="search">
                <Search aria-hidden="true" />
                <input
                  aria-label="חיפוש אתר"
                  placeholder="חיפוש"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <label className="sort-control">
                <ArrowDownUp aria-hidden="true" />
                <select
                  aria-label="מיון אתרים"
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value);
                    try {
                      localStorage.setItem(SORT_KEY, e.target.value);
                    } catch {
                      /* storage optional */
                    }
                  }}
                >
                  <option value="activity">פעילות</option>
                  <option value="change">שינוי</option>
                  <option value="name">שם</option>
                </select>
              </label>
            </>
          }
          bleed
        >
          {comparisonError && (
            <p className="status-line is-attention">
              ההשוואה לתקופה הקודמת לא נטענה
            </p>
          )}
          <div className="comparison-labels" aria-hidden="true">
            <span>אתר</span>
            <span title="מבקרים משוערים">
              <Users />
              <span className="comparison-label-text">מבקרים</span>
            </span>
            <span title="ביקורים שנמדדו">
              <Activity />
              <span className="comparison-label-text">ביקורים</span>
            </span>
            <span title="צפיות שנרשמו">
              <Eye />
              <span className="comparison-label-text">צפיות</span>
            </span>
            <span>שינוי</span>
          </div>
          <ol className="comparison-list">
            {visibleSites.map((site) => (
              <li key={site.app_id}>
                <Link
                  className="comparison-row-link"
                  to={destination(site.app_id)}
                >
                  <span className="comparison-identity">
                    <span
                      className={`site-health ${site.health?.status === "online" ? "is-healthy" : "is-attention"}`}
                      role="img"
                      aria-label={
                        site.health?.status === "online"
                          ? "זמין בבדיקה האחרונה"
                          : site.health
                            ? "דורש בדיקה"
                            : "מצב זמינות לא ידוע"
                      }
                      title={
                        site.health?.status === "online"
                          ? "זמין בבדיקה האחרונה"
                          : site.health
                            ? "דורש בדיקה"
                            : "מצב זמינות לא ידוע"
                      }
                    >
                      {site.health?.status === "online" ? (
                        <CircleCheck />
                      ) : site.health ? (
                        <TriangleAlert />
                      ) : (
                        <CircleHelp />
                      )}
                    </span>
                    <span className="comparison-site-name">
                      <b dir="auto">{site.name}</b>
                      <small dir="ltr">{siteLocation(site.url)}</small>
                    </span>
                  </span>
                  <span
                    className="comparison-value"
                    aria-label={`מבקרים משוערים: ${formatNumber(site.browser_signal_visitors)}`}
                  >
                    <Users aria-hidden="true" />
                    <strong>
                      {formatNumber(site.browser_signal_visitors)}
                    </strong>
                  </span>
                  <span
                    className="comparison-value comparison-value--activity"
                    aria-label={`ביקורים שנמדדו: ${formatNumber(site.browser_signal_sessions)}`}
                  >
                    <strong>
                      {formatNumber(site.browser_signal_sessions)}
                    </strong>
                    <span className="activity-meter" aria-hidden="true">
                      <i
                        style={{
                          width: `${(Math.max(0, Number(site.browser_signal_sessions) || 0) / peakSessions) * 100}%`,
                        }}
                      />
                    </span>
                  </span>
                  <span
                    className="comparison-value"
                    aria-label={`עמודים שנפתחו: ${formatNumber(site.browser_signal_page_views)}`}
                  >
                    <Eye aria-hidden="true" />
                    <strong>
                      {formatNumber(site.browser_signal_page_views)}
                    </strong>
                  </span>
                  <span className="comparison-change">
                    {!Number(site.browser_signal_sessions) &&
                    !Number(site.previous) ? (
                      <small
                        title={site.last_any_signal_at ? `אות אחרון מהאתר (כולל בדיקה אוטומטית): ${formatDateTime(site.last_any_signal_at)}` : undefined}
                      >
                        {site.last_signal_at
                          ? `ביקור אחרון ${formatAgo(site.last_signal_at)}`
                          : site.last_any_signal_at
                            ? "ללא ביקורים שנמדדו"
                            : "לא נמדד"}
                      </small>
                    ) : (
                      <Change
                        current={site.browser_signal_sessions}
                        previous={site.previous}
                      />
                    )}
                    {/* The warning qualifies a shown change; "no previous" and "0" need no second caveat. */}
                    {!site.browser_signal_page_views || !Number(site.previous) || Number(site.previous) === Number(site.browser_signal_sessions) ? null : (
                      site.browser_signal_sessions < 30 && (
                        <TriangleAlert
                          className="sample-warning"
                          role="img"
                          aria-label="מדגם קטן"
                          title="מדגם קטן: פחות מ־30 ביקורים"
                        />
                      )
                    )}
                  </span>
                  <ChevronLeft className="comparison-open" aria-hidden="true" />
                </Link>
                <SiteLink
                  className="site-open-link"
                  href={site.url}
                  aria-label={`פתיחת האתר ${site.name}`}
                  title={`פתיחת ${site.name} (ביקור פנימי, לא נספר)`}
                >
                  <ExternalLink aria-hidden="true" />
                </SiteLink>
              </li>
            ))}
          </ol>
          {foldIdle && idleCount > 1 && (
            <button
              type="button"
              className="idle-toggle"
              aria-expanded={showIdle}
              onClick={() => setShowIdle((value) => !value)}
            >
              {showIdle
                ? "הסתרת אתרים ללא פעילות"
                : `עוד ${formatNumber(idleCount)} אתרים ללא פעילות`}
            </button>
          )}
          {!sites.length && (
            <div className="filter-empty">
              <Empty
                text={
                  search || filter !== "all"
                    ? "אין אתרים שתואמים לסינון"
                    : "אין אתרים מוגדרים למדידה"
                }
              />
              {(search || filter !== "all") && (
                <button
                  className="btn"
                  onClick={() => {
                    setSearch("");
                    setFilter("all");
                  }}
                >
                  הצגת כל האתרים
                </button>
              )}
            </div>
          )}
        </Panel>
        <TrafficChart
          data={data}
          previous={previous}
          comparisonError={comparisonError}
          marks={marks}
        />
        {data?.range && <ChartNotes range={data.range} onMarks={setMarks} />}
        <details className="measurement-details">
          <summary>אבחון מדידה</summary>
          <StatRow>
            <Stat
              label="כתובות רשת שונות"
              value={summary.unique_candidates}
              hint={CONNECTION_HINT}
            />
            <Stat label="פתיחות עמודים לפי השרת" value={summary.page_views} />
            <Stat label="בקשות אוטומטיות שסוננו" value={summary.bot_requests} />
          </StatRow>
          <Panel
            title="פילוח לפי נתוני השרת"
            action={
              <Tabs
                tabs={[
                  { id: "pages", label: "עמודים" },
                  { id: "locations", label: "מיקומים" },
                  { id: "devices", label: "מכשירים" },
                  { id: "referrers", label: "מקורות" },
                ]}
                value={breakdown}
                onChange={setBreakdown}
              />
            }
          >
            <RankedList
              items={data?.[breakdown]}
              empty="אין מדידות לפילוח בטווח הזה"
            />
          </Panel>
        </details>
      </DataState>
    </div>
  );
};
export default VisitorOverview;
