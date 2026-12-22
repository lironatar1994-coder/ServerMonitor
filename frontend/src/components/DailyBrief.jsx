import { Link, useLocation } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { Hint } from './AnalyticsParts';
import { formatNumber } from '../lib/format';
import { rangeSearch } from '../lib/dailyCheck';

const destination = (item, range = item) =>
  `/visitors/${item.app_id}${rangeSearch(range)}&view=${item.view || 'overview'}${item.kind === 'missing' ? '#missing' : !item.view || item.kind === 'speed' ? '#speed' : ''}`;

export default function DailyBrief({ report }) {
  const { hash } = useLocation();
  if (report?.failed) return <p className="status-line is-attention" role="status">סיכום אתמול לא נטען</p>;
  if (!report) return null;
  const { visits, before, clicks, speeds, highlights } = report;
  const change = visits - before;
  return (
    <details className="panel monitor-fold" id="daily" open={hash === '#daily'}>
      <summary>
        <strong>סיכום אתמול</strong>
        <span>{formatNumber(visits)} ביקורים שנמדדו · {formatNumber(clicks)} לחיצות קשר</span>
        {speeds.total > 0 && <b className="is-attention">טעינה איטית · {speeds.total}</b>}
      </summary>
      <div className="monitor-fold__body">
        <p className="status-line">
          {report.periodKey.split('-').reverse().join('.')} · אתרים בדיווח היומי · {change ? `${formatNumber(Math.abs(change))} ביקורים ${change > 0 ? 'יותר' : 'פחות'} מהיום שלפניו` : 'ללא שינוי במספר הביקורים שנמדדו'}
          {Math.min(visits, before) < 30 && ' · מדגם קטן'}
        </p>
        {highlights.length ? highlights.map(item => (
          <Link key={item.app_id + item.kind} className="monitor-entry" to={destination(item)}>
            <span><b>{item.name}</b><small>{item.text}</small>{item.path && <bdi dir="auto">{item.path}</bdi>}</span>
            <span className="monitor-entry__action">{item.action}</span><ChevronLeft aria-hidden="true" />
          </Link>
        )) : <p className="status-line">אין מספיק מדידות לזיהוי שינוי.</p>}
        <h3>טעינה איטית · 7 ימים מלאים <Hint text="לכל עמוד ולכל גודל מסך בנפרד, לפחות 20 מדידות של טעינת התוכן הראשי. מוצגים עד 12 המקרים האיטיים ביותר שבהם האחוזון ה־75 עבר 4 שניות." /></h3>
        <p className="status-line">{speeds.measured} מתוך {speeds.sites} אתרים עם מספיק מדידות{speeds.measured > 0 && !speeds.total ? ' · לא נמצאה חריגה במדגם' : ''}</p>
        {speeds.pages.map(row => (
          <Link className="monitor-entry" key={JSON.stringify([row.app_id, row.path, row.device])} to={destination(row, speeds)}>
            <span><b>{row.name}</b><bdi dir="auto">{row.path}</bdi></span>
            <span><strong className="is-attention">{(row.lcp_ms / 1000).toFixed(1)} שנ׳ · {row.device_label}</strong>
              <small>{formatNumber(row.samples)} מדידות</small></span>
            <ChevronLeft aria-hidden="true" />
          </Link>
        ))}
      </div>
    </details>
  );
}
