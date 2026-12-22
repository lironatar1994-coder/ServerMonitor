import { formatNumber } from './format';

// SHAY's own names, as the player sees them in the game.
const MAPS = { arena: 'The Factory Yard', frozen: 'The Frozen Pass', mine: 'The Old Mine', green: 'The Green', ridge: 'The Ridge', snowline: 'The Snowline',
  city: 'The Sea Gate', factory: 'The Factory', training: 'Training field', relay: 'Prologue' };
const HEROES = { pure: 'Striker', dragon: 'The Dragon', lightning: 'Lightning', shadow: 'Shadower' };
const ROBOTS = ['bruiser', 'gunner', 'guard', 'drone', 'tank', 'titan', 'striker', 'rival', 'bomber', 'medic', 'harpooner', 'overseer', 'frame', 'walker', 'warden', 'spotter', 'captain', 'contender'];
const spaced = (value) => { const text = String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/-/g, ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };

export const MODES = { expedition: 'מסע', patrol: 'סיור', story: 'סיפור', training: 'אימון', prologue: 'פתיחה' };
export const STATUS = { live: 'משחק עכשיו', died: 'נפל', won: 'ניצח', left: 'יצא באמצע' };
export const mapName = (id) => MAPS[id] || spaced(id);
export const heroName = (id) => HEROES[id] || spaced(id);
/** The robot behind the last blow: `titanGrab` is the Titan's; anything else keeps the attack's own name. */
export const killerName = (id) => spaced(ROBOTS.find((robot) => String(id).startsWith(robot)) || id);
export const recordName = (id) => mapName(String(id).replace(/^exp-/, ''));
export const deviceName = (value) => ({ Mobile: 'נייד', Desktop: 'מחשב' })[value] || 'מכשיר לא ידוע';
export const playerName = (row) => row.name || `שחקן ${row.number ?? ''}`.trim();
export const playerPlace = (row) => [deviceName(row.device), row.city || row.country].filter(Boolean).join(' · ');

/** Play time: seconds under a minute, minutes and seconds under an hour, then hours and minutes. */
export function playTime(value) {
  const seconds = Math.max(0, Math.round(Number(value) || 0)), two = (n) => String(n).padStart(2, '0');
  if (seconds < 60) return `${formatNumber(seconds)} שנ׳`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${two(seconds % 60)} דק׳`;
  return `${formatNumber(Math.floor(seconds / 3600))}:${two(Math.floor(seconds % 3600 / 60))} שע׳`;
}
