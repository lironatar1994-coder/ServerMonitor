import { Link } from 'react-router-dom';
import { Hint } from './AnalyticsParts';
import { formatDateTime, formatNumber } from '../lib/format';

const status = { success: 'הושלם', running: 'מתבצע', waiting: 'ממתין', failed: 'נכשל', expired: 'זמן ההמתנה הסתיים', interrupted: 'הופסק' };
const ms = sample => sample?.samples ? formatNumber(sample.ms) + ' ms' : '—';
const elapsed = (start, end) => {
  const s = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  return s < 60 ? s + ' שנ׳' : Math.round(s / 60) + ' דק׳';
};

function Impact({ impact }) {
  if (!impact) return null;
  return <span className="deployment-impact">
    <small>לפני <bdi dir="ltr">{ms(impact.before)}</bdi> · אחרי <bdi dir="ltr">{ms(impact.after)}</bdi></small>
    {impact.outage && <small className="is-danger">תקלה סמוכה · {formatDateTime(impact.outage)}</small>}
  </span>;
}

function Release({ job }) {
  const repo = job.repo && `https://github.com/lironatar1994-coder/${job.repo}`;
  const compare = job.previous && job.previous !== job.revision && job.previous.length === 40;
  const link = repo && (compare ? `${repo}/compare/${job.previous}...${job.revision}` : `${repo}/commit/${job.revision}`);
  const revision = <bdi dir="ltr">{repo ? job.revision.slice(0, 9) : job.revision}</bdi>;
  return <div className="monitor-entry release-row">
    <span>
      <Link to={`/services/${job.app_id}`}>{job.name}</Link>
      <small>{formatDateTime(job.started || job.queued)} · <b className={job.status === 'success' ? 'is-healthy' : 'is-attention'}>{status[job.status]}</b>
        {job.started && job.finished && <> · {elapsed(job.started, job.finished)}</>}</small>
    </span>
    {link ? <a href={link} target="_blank" rel="noreferrer">{compare ? 'שינויים' : 'גרסה'} {revision}</a> : revision}
    <Impact impact={job.impact} />
  </div>;
}

export default function DeploymentHistory({ data }) {
  if (!data) return <p className="status-line is-attention">היסטוריית הגרסאות לא נטענה</p>;
  const { history, active, starts, available } = data;
  const last = history[0];
  return (
    <details className="monitor-fold panel" open={active.length > 0}>
      <summary><strong>גרסאות ותור פריסה</strong>
        {!available ? <b className="is-attention">התור לא זמין</b> :
          active.length ? <span>{active[0].name} · {status[active[0].status]} · {active.filter(job => job.status === 'waiting').length} בהמתנה</span> :
          <span>התור פנוי{last && <> · {last.name} · {status[last.status]} · {formatDateTime(last.finished || last.queued)}</>}</span>}
      </summary>
      <div className="monitor-fold__body">
        {active.map(job => <Release key={job.queued + job.app_id} job={job} />)}
        <h3>פריסות אחרונות <Hint text="מוצגות עד 30 פריסות דרך התור המשותף. זמני התגובה הם ממוצעי הבדיקות בחצי השעה שלפני תחילת הפריסה ואחרי סיומה. קו מציין שעדיין אין מדידה. תקלה סמוכה החלה בזמן הפריסה או בחצי השעה שאחריה. סמיכות בזמן אינה מעידה על הסיבה." /></h3>
        {history.map(job => <Release key={job.queued + job.app_id} job={job} />)}
        {!history.length && available && <p className="status-line">טרם הסתיימו פריסות בתור</p>}
        <details className="monitor-fold">
          <summary><strong>הפעלות שירותים</strong><span>עד 20 אחרונות ב־30 יום</span></summary>
          <p className="status-line">הפעלה יכולה להתרחש גם בלי שינוי גרסה. ההשוואה היא לחצי שעה מכל צד.</p>
          {starts.map(row => <div className="monitor-entry release-row" key={row.at + row.app_id}>
            <Link to={`/services/${row.app_id}`}>{row.name}</Link><span>{formatDateTime(row.at)}</span><Impact impact={row.impact} />
          </div>)}
          {!starts.length && <p className="status-line">לא נרשמו הפעלות בטווח הזה</p>}
        </details>
      </div>
    </details>
  );
}
