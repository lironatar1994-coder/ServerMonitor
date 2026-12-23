import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ChevronLeft, ChevronRight, Clock3, Flag, Gamepad2, RotateCcw, Trophy, Users, X } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { apiFetch, rangeQuery } from '../lib/api';
import { formatDateTime, formatNumber } from '../lib/format';
import { heroName, killerName, mapName, MODES, playerName, playerPlace, playTime, recordName, STATUS } from '../lib/gameLabels';
import { getSessionSnapshot, subscribeSession } from '../lib/session';
import { DataState, Empty, Hint, Panel, RankedList, Stat, StatRow, Tabs } from './AnalyticsParts';
import Modal from './Modal';
import './game-log.css';

const TONES = { live: 'is-online', won: 'is-online', died: 'is-offline', left: '' };
const RESULTS = { cleared: 'עבר', died: 'נפל', playing: 'לא הסתיים' };
const SORTS = {
  last: ['שיחק לאחרונה', (a, b) => b.last_played.localeCompare(a.last_played)],
  wave: ['גל שיא', (a, b) => b.best_wave - a.best_wave || b.best_score - a.best_score],
  time: ['זמן משחק', (a, b) => b.seconds - a.seconds],
  runs: ['משחקים', (a, b) => b.runs - a.runs],
  retries: ['ניסיונות חוזרים', (a, b) => b.retries - a.retries]
};
const waveLabel = (value) => (value ? `גל ${formatNumber(value)}` : 'לא התחיל גל');
const percent = (part, total) => (total ? `${Math.round(part / total * 100)}%` : '—');

function useGameData(path) {
  const [state, setState] = useState({ key: null, data: null, error: '' });
  const [turn, setTurn] = useState(0);
  const key = `${turn}:${path}`; // (what is on screen stays there while the next answer is on its way)
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    apiFetch(path, { signal: controller.signal })
      .then((data) => active && setState({ key, data, error: '' }))
      .catch((error) => active && setState({ key, data: null, error: error.message }));
    return () => { active = false; controller.abort(); };
  }, [path, key]);
  const retry = useCallback(() => setTurn((value) => value + 1), []);
  return { data: state.data, error: state.key === key ? state.error : '', loading: state.key !== key, retry };
}

function Pages({ page, limit, total, onChange, label }) {
  const last = Math.ceil(total / limit);
  if (last <= 1) return null;
  return <div className="pagination">
    <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label={`${label}: חדשים יותר`}><ChevronRight aria-hidden="true" /></button>
    <span>{page} / {last}</span>
    <button type="button" disabled={page >= last} onClick={() => onChange(page + 1)} aria-label={`${label}: ישנים יותר`}><ChevronLeft aria-hidden="true" /></button>
  </div>;
}

function Run({ run, onPlayer }) {
  const facts = [
    ['גיבור', heroName(run.hero)], ['ניקוד', formatNumber(run.score)], ['רובוטים שהופלו', formatNumber(run.kills)], ['פגיעות שספג', formatNumber(run.hits)],
    ...(run.killer ? [['נפל מול', killerName(run.killer)]] : []), ...(run.coop ? [['שני שחקנים', run.coop === 'online' ? 'ברשת' : 'באותו מכשיר']] : []),
    ['שליטה', { touch: 'מגע', gamepad: 'שלט', keyboard: 'מקלדת' }[run.input] || 'לא ידוע'], ...(run.build ? [['גרסה', run.build]] : [])
  ];
  return <li><details className="game-run">
    <summary>
      <span className="game-run__who"><b>{onPlayer ? playerName(run) : <bdi dir="ltr">{mapName(run.map)}</bdi>}</b>
        <small>{formatDateTime(run.started_at)} · {MODES[run.mode]}{onPlayer && <> · <bdi dir="ltr">{mapName(run.map)}</bdi></>}</small></span>
      <strong className="game-run__wave">{waveLabel(run.wave)}</strong>
      <span className="game-run__time">{playTime(run.seconds)}</span>
      <span className="game-run__end"><span className={`chip ${TONES[run.status]}`}>{STATUS[run.status]}</span>{run.attempt > 1 && <span className="chip">ניסיון {formatNumber(run.attempt)}</span>}</span>
    </summary>
    <div className="game-run__body">
      <dl className="game-facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
      {run.waves.length > 0 && <table className="game-waves">
        <thead><tr><th>גל</th><th>תוצאה</th><th>זמן</th><th>פגיעות</th><th>ציון</th></tr></thead>
        <tbody>{run.waves.map((wave) => <tr key={wave.wave}>
          <td>{formatNumber(wave.wave)}{wave.name && <small><bdi dir="ltr">{wave.name}</bdi></small>}</td>
          <td className={wave.result === 'died' ? 'is-danger' : ''}>{RESULTS[wave.result]}</td><td>{playTime(wave.seconds)}</td><td>{formatNumber(wave.hits)}</td><td><bdi>{wave.grade || '—'}</bdi></td>
        </tr>)}</tbody>
      </table>}
      {onPlayer && <button type="button" className="btn" onClick={() => onPlayer(run.player_id)}>כל המשחקים של {playerName(run)}</button>}
    </div>
  </details></li>;
}

function PlayerForm({ appId, player, onSaved }) {
  const [name, setName] = useState(player.name);
  const [mine, setMine] = useState(player.mine);
  const [state, setState] = useState('');
  const save = async (event) => {
    event.preventDefault();
    setState('saving');
    try {
      await apiFetch(`/visitor-analytics/apps/${appId}/game/players/${player.id}`, { method: 'PATCH', body: JSON.stringify({ name, mine }) });
      setState('saved'); onSaved();
    } catch (error) { setState(error.message); }
  };
  return <form className="form game-name" onSubmit={save}>
    <label>שם שרק הצוות רואה<input dir="auto" maxLength={40} value={name} placeholder={`שחקן ${player.number}`} onChange={(event) => { setName(event.target.value); setState(''); }} /></label>
    <label className="game-check"><input type="checkbox" checked={mine} onChange={(event) => { setMine(event.target.checked); setState(''); }} /> זה אני, לא לספור</label>
    <button className="btn" disabled={state === 'saving'}>שמירה</button>
    {state && state !== 'saving' && <p role="status" className={`status-line ${state === 'saved' ? '' : 'is-attention'}`}>{state === 'saved' ? 'נשמר' : state}</p>}
  </form>;
}

function PlayerHistory({ appId, id, canEdit, onClose, onSaved }) {
  const [page, setPage] = useState(1);
  const { data, error, loading, retry } = useGameData(`/visitor-analytics/apps/${appId}/game/players/${id}?page=${page}`);
  const player = data?.player, summary = data?.summary;
  const records = Object.entries(player?.records || {}).filter(([, row]) => row.wave);
  return <Modal label="היסטוריית שחקן" onClose={onClose} className="visitor-history">
    <header className="visitor-history__head"><h2>{player ? playerName(player) : 'שחקן'}</h2><button type="button" className="icon-btn" onClick={onClose} aria-label="סגירת היסטוריית השחקן"><X aria-hidden="true" /></button></header>
    <DataState loading={loading && !data} error={error} onRetry={retry}>
      {data && <>
        <p className="status-line">{playerPlace(player)} · שיחק לראשונה {formatDateTime(player.first_seen)} · לאחרונה {formatDateTime(player.last_seen)}</p>
        <dl className="game-facts game-facts--totals">
          {[['משחקים', formatNumber(summary.runs)], ['גל שיא', formatNumber(summary.best_wave)], ['זמן משחק', playTime(summary.seconds)], ['ניסיונות חוזרים', formatNumber(summary.retries)],
            ['הרצף הארוך ביותר', `${formatNumber(summary.longest_streak)} ברצף`], ['נפילות', formatNumber(summary.died)], ['ניצחונות', formatNumber(summary.won)], ['ימים ששיחק', formatNumber(summary.days)],
            ['ניקוד שיא', formatNumber(summary.best_score)], ['רובוטים שהופלו', formatNumber(summary.kills)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd><bdi>{value}</bdi></dd></div>)}
        </dl>
        {records.length > 0 && <>
          <h3 className="game-title">שיאים ששמורים אצלו במכשיר <Hint text="הגל האחרון שהשלים בכל מפה. המשחק שומר את השיאים במכשיר, ולכן הם כוללים גם משחקים מלפני תחילת המדידה." /></h3>
          <dl className="game-facts">{records.map(([map, row]) => <div key={map}><dt><bdi dir="ltr">{recordName(map)}</bdi></dt><dd>{waveLabel(row.wave)}</dd></div>)}</dl>
        </>}
        {canEdit && <PlayerForm key={player.id} appId={appId} player={player} onSaved={() => { retry(); onSaved(); }} />}
        <h3 className="game-title">כל המשחקים</h3>
        <ol className="game-runs">{data.runs.map((run) => <Run key={run.id} run={run} />)}</ol>
        <Pages page={page} limit={data.limit} total={summary.runs} onChange={setPage} label="משחקי השחקן" />
      </>}
    </DataState>
  </Modal>;
}

function Players({ rows, onSelect }) {
  const [sort, setSort] = useState('last');
  const sorted = [...rows].sort(SORTS[sort][1]);
  const tags = (row) => <>{row.live && <span className="chip is-online">משחק עכשיו</span>}{row.new && <span className="chip">חדש</span>}{row.own && <span className="chip">שלי</span>}</>;
  return <Panel title="מי שיחק" bleed hint="כל שחקן הוא דפדפן אחד, לפי מזהה אקראי שנשמר בו. אותו אדם בטלפון ובמחשב ייספר פעמיים. אפשר לתת לשחקן שם בלחיצה עליו."
    action={rows.length > 1 && <label className="sort-control">מיון<select value={sort} onChange={(event) => setSort(event.target.value)}>{Object.entries(SORTS).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}</select></label>}>
    <div className="table-wrap">
      <table className="data-table game-players">
        <thead><tr><th>שחקן</th><th>גל שיא</th><th>משחקים</th><th>ניסיונות חוזרים</th><th>זמן משחק</th><th>שיחק לאחרונה</th></tr></thead>
        <tbody>{sorted.map((row) => <tr key={row.id} onClick={() => onSelect(row.id)}>
          <td><button type="button" className="connection-open" onClick={(event) => { event.stopPropagation(); onSelect(row.id); }}><bdi>{playerName(row)}</bdi>{tags(row)}</button><small>{playerPlace(row)}</small></td>
          <td><strong>{formatNumber(row.best_wave)}</strong></td><td>{formatNumber(row.runs)}</td><td>{formatNumber(row.retries)}</td><td>{playTime(row.seconds)}</td><td>{formatDateTime(row.last_played)}</td>
        </tr>)}</tbody>
      </table>
      <ul className="record-list">{sorted.map((row) => <li key={row.id}><button type="button" onClick={() => onSelect(row.id)}>
        <span className="record-list__top"><b>{playerName(row)} {tags(row)}</b><strong>{waveLabel(row.best_wave)}</strong></span>
        <small>{formatNumber(row.runs)} משחקים · {formatNumber(row.retries)} חוזרים · {playTime(row.seconds)}</small>
        <small>{playerPlace(row)} · {formatDateTime(row.last_played)}</small>
      </button></li>)}</ul>
    </div>
  </Panel>;
}

function Waves({ rows }) {
  const modes = ['expedition', 'patrol'].filter((mode) => rows.some((row) => row.mode === mode));
  const [choice, setChoice] = useState('expedition');
  const mode = modes.includes(choice) ? choice : modes[0];
  const shown = rows.filter((row) => row.mode === mode);
  const most = Math.max(...shown.map((row) => row.tries), 1);
  return <Panel title="עד איזה גל מגיעים" hint="כמה פעמים התחילו כל גל, בכמה מהן עברו אותו ובכמה נפלו בו. ההפרש הוא יציאה באמצע. במסע הגלים ממוספרים לאורך כל הדרך; בסיור הספירה מתחילה מ־1 בכל מפה.">
    {modes.length > 1 && <Tabs label="סוג משחק" tabs={modes.map((id) => ({ id, label: MODES[id] }))} value={mode} onChange={setChoice} />}
    {shown.length ? <table className="game-funnel">
      <thead><tr><th>גל</th><th>התחילו</th><th>עברו</th><th>נפלו</th><th>זמן ממוצע לגל</th></tr></thead>
      <tbody>{shown.map((row) => <tr key={row.wave}>
        <td>{formatNumber(row.wave)}{row.name && <small><bdi dir="ltr">{row.name}</bdi></small>}</td>
        <td><span className="game-bar"><i aria-hidden="true" style={{ inlineSize: `${row.tries / most * 100}%` }} /><b>{formatNumber(row.tries)}</b></span></td>
        <td>{percent(row.cleared, row.tries)}</td><td className={row.died ? 'is-danger' : ''}>{formatNumber(row.died)}</td><td>{row.seconds == null ? '—' : playTime(row.seconds)}</td>
      </tr>)}</tbody>
    </table> : <Empty text="עדיין לא התחיל גל בטווח הזה" />}
  </Panel>;
}

function Runs({ appId, filter, onPlayer }) {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, error, loading, retry } = useGameData(`/visitor-analytics/apps/${appId}/game/runs?${filter}&status=${status}&page=${page}`);
  return <Panel title="יומן משחקים" bleed action={<Tabs label="איך הסתיים" tabs={[{ id: '', label: 'הכול' }, ...Object.entries(STATUS).filter(([id]) => id !== 'live').map(([id, label]) => ({ id, label }))]} value={status} onChange={(value) => { setStatus(value); setPage(1); }} />}>
    <DataState loading={loading && !data} error={error} onRetry={retry}>
      {data?.runs.length ? <ol className={`game-runs ${loading ? 'is-busy' : ''}`}>{data.runs.map((run) => <Run key={run.id} run={run} onPlayer={onPlayer} />)}</ol> : <Empty text="אין משחקים כאלה בטווח הזה" />}
      {data && <Pages page={page} limit={data.limit} total={data.total} onChange={setPage} label="יומן משחקים" />}
    </DataState>
  </Panel>;
}

export default function GameLog({ appId, range }) {
  const user = useSyncExternalStore(subscribeSession, getSessionSnapshot);
  const canEdit = ['owner', 'editor'].includes(user?.role);
  const [query, setQuery] = useSearchParams();
  const [mode, setMode] = useState('');
  const [own, setOwn] = useState(false);
  const filter = `${rangeQuery(range)}&mode=${mode}&own=${own ? 1 : 0}`;
  const { data, error, loading, retry } = useGameData(`/visitor-analytics/apps/${appId}/game?${filter}`);
  const selected = /^\d+$/.test(query.get('player') || '') ? query.get('player') : null;
  const select = (id) => {
    const next = new URLSearchParams(query);
    if (id) { next.set('view', 'game'); next.set('player', id); } else next.delete('player');
    setQuery(next, { replace: !id });
  };
  const summary = data?.summary, previous = data?.previous;
  return <section aria-label="משחקים ושחקנים" className={`game-log ${loading && data ? 'is-busy' : ''}`}>
    <div className="game-filters">
      <label className="sort-control">סוג משחק<select value={mode} onChange={(event) => setMode(event.target.value)}><option value="">הכול</option>{Object.entries(MODES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label className="game-check"><input type="checkbox" checked={own} onChange={(event) => setOwn(event.target.checked)} /> כולל המשחקים שלי{data?.hidden_own > 0 && ` (${formatNumber(data.hidden_own)})`}</label>
      <Hint text="משחקים מהרשת של המחשבים שלך, ושחקנים שסומנו ״זה אני״, נשמרים אבל לא נספרים עד שמסמנים כאן. דפדפן שסומן פנימי בהגדרות לא נרשם כלל." />
    </div>
    <DataState loading={loading && !data} error={error} onRetry={retry}>
      {summary?.runs > 0 ? <>
        <StatRow label="סיכום משחקים">
          <Stat icon={Users} label="שחקנים" value={summary.players} previous={previous.players} tone="forest" foot={summary.new_players > 0 && `${formatNumber(summary.new_players)} חדשים`} />
          <Stat icon={Gamepad2} label="משחקים" value={summary.runs} previous={previous.runs} />
          <Stat icon={Trophy} label="הגל הגבוה ביותר" value={summary.best_wave} previous={previous.best_wave} />
          <Stat icon={Clock3} label="זמן משחק" value={playTime(summary.seconds)} foot={`${playTime(summary.seconds / summary.runs)} בממוצע`} hint="זמן פעיל בלבד: בלי הפסקות, תפריט ומסך הסיום." />
          <Stat icon={RotateCcw} label="ניסיונות חוזרים" value={summary.retries} previous={previous.retries} hint="משחק שהתחיל שוב באותה מפה בתוך חצי שעה, אחרי נפילה או יציאה באמצע. במסע חוזרים אחרי נפילה לתחילת הפרק." />
          <Stat icon={Flag} label="נפילות" value={summary.died} previous={previous.died} foot={`${formatNumber(summary.won)} ניצחונות`} />
        </StatRow>
        <Players rows={data.players} onSelect={select} />
        <Waves rows={data.waves} />
        <Runs key={filter} appId={appId} filter={filter} onPlayer={select} />
        <div className="game-breakdown">
          <Panel title="מול מי נופלים"><RankedList items={data.killers} labelFor={(value) => <bdi dir="ltr">{killerName(value)}</bdi>} empty="אין נפילות בטווח הזה" /></Panel>
          <Panel title="גיבורים"><RankedList items={data.heroes} labelFor={(value) => <bdi dir="ltr">{heroName(value)}</bdi>} /></Panel>
          <Panel title="מפות"><RankedList items={data.maps} labelFor={(value) => <bdi dir="ltr">{mapName(value)}</bdi>} /></Panel>
        </div>
      </> : <Panel><Empty icon={Gamepad2} text={data?.hidden_own > 0 ? `בטווח הזה שיחקת רק אתה (${formatNumber(data.hidden_own)} משחקים)` : data?.last_run_at ? `אין משחקים בטווח הזה. המשחק האחרון: ${formatDateTime(data.last_run_at)}` : 'עדיין לא נרשמו משחקים. היומן מתחיל מהגרסה של 23.12.2026.'} /></Panel>}
    </DataState>
    {selected && <PlayerHistory key={selected} appId={appId} id={selected} canEdit={canEdit} onClose={() => select(null)} onSaved={retry} />}
  </section>;
}
