import { useState } from 'react';
import { Panel, Empty, StatRow, Stat } from './AnalyticsParts';
import { pageName } from '../lib/analyticsLabels';
import { formatNumber } from '../lib/format';

const count = rows => rows.reduce((sum, row) => sum + row.clicks, 0);

function Ranking({ rows, empty }) {
  if (!rows.length) return <Empty text={empty} />;
  const highest = Math.max(...rows.map(row => row.clicks));
  return (
    <ol className="zone-ranking">
      {rows.map(row => (
        <li key={row.key}>
          <div><b>{row.label}</b><small>{row.detail}</small></div>
          <strong>{formatNumber(row.clicks)}</strong>
          <i aria-hidden="true" style={{ width: `${row.clicks / highest * 100}%` }} />
        </li>
      ))}
    </ol>
  );
}

export default function BestPresentClicks({ rows = [] }) {
  const [page, setPage] = useState('');
  const [section, setSection] = useState('');
  const paths = [...new Set(rows.map(row => row.path))].sort();
  const currentPage = paths.includes(page) ? page : '';
  const byPage = currentPage ? rows.filter(row => row.path === currentPage) : rows;
  const sections = [...new Set(byPage.map(row => row.section))];
  const currentSection = sections.includes(section) ? section : '';
  const selected = currentSection ? byPage.filter(row => row.section === currentSection) : byPage;
  const controls = selected.filter(row => !row.area);
  const sectionsRanked = sections.filter(key => !currentSection || key === currentSection).map(key => {
    const group = selected.filter(row => row.section === key);
    const actions = count(group.filter(row => !row.area));
    return {key, label: key, clicks: count(group), detail: `${formatNumber(actions)} בכפתורים ובקישורים · ${formatNumber(count(group) - actions)} בשאר האזור`};
  }).sort((a,b) => b.clicks - a.clicks);
  return (
    <section className="product-analytics" aria-label="לחיצות באתר">
      <Panel title="לחיצות לפי אזור וכפתור">
        {rows.length ? <div className="grid grid--1-1">
          <label className="sort-control scroll-filter">עמוד
            <select dir="auto" value={currentPage} onChange={e => {setPage(e.target.value); setSection('');}}>
              <option value="">כל העמודים</option>
              {paths.map(path => <option key={path} value={path}>{pageName(path, 'BestPresent English')}</option>)}
            </select>
          </label>
          <label className="sort-control scroll-filter">אזור
            <select value={currentSection} onChange={e => setSection(e.target.value)}>
              <option value="">כל האזורים</option>
              {sections.map(key => <option key={key}>{key}</option>)}
            </select>
          </label>
        </div> : <Empty text="עדיין לא נמדדו לחיצות בעמודים הציבוריים בטווח הזה." />}
        <p className="status-line">המדידה החלה ב־17.12.2026 בסביבות 09:05 (שעון ישראל). כל לחיצה נספרת פעם אחת באזור שלה. לחיצות חוזרות באותו ביקור נספרות בנפרד. פעילות אוטומטית מסוננת.</p>
      </Panel>
      {rows.length > 0 && <>
        <StatRow label="לחיצות לפי הסינון">
          <Stat label="כל הלחיצות" value={count(selected)} />
          <Stat label="כפתורים וקישורים" value={count(controls)} tone="forest" />
          <Stat label="לחיצות בשאר השטח" value={count(selected) - count(controls)} />
        </StatRow>
        <div className="grid grid--1-1">
          <Panel title="אזורים בעמוד">
            <Ranking rows={sectionsRanked} empty="לא נמדדו לחיצות באזור הזה." />
          </Panel>
          <Panel title="כפתורים וקישורים" hint="כל שורה מציגה את הפעולה, העמוד והאזור שבהם לחצו, ואת מספר הביקורים שכללו לחיצה כזאת.">
            <Ranking empty="לא נמדדו לחיצות על כפתורים או קישורים באזור הזה." rows={controls.map(row => ({
              key: [row.path, row.section, row.action].join('|'), label: row.action, clicks: row.clicks,
              detail: <><bdi>{pageName(row.path, 'BestPresent English')}</bdi> · {row.section} · {formatNumber(row.sessions)} ביקורים</>
            }))} />
          </Panel>
        </div>
      </>}
    </section>
  );
}
