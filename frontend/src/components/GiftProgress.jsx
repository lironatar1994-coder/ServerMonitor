import { Panel } from './AnalyticsParts';
import { formatNumber } from '../lib/format';

function Totals({ rows, totals }) {
  return <dl className="spec-list">
    {rows.map(([key, label]) => (
      <div key={key}><dt>{label}</dt><dd>{formatNumber(totals[key] ?? 0)}</dd></div>
    ))}
  </dl>;
}

export default function GiftProgress({ report }) {
  if (!report || report.beforeLaunch) return (
    <Panel title="תהליך היצירה">
      <p>{report ? 'המדידה מתחילה ב־17.12.2026.' : 'נתוני היצירה אינם זמינים כרגע.'}</p>
    </Panel>
  );
  const { first, last, stages, gifts } = report;
  return (
    <section className="product-analytics" aria-label="שלבי יצירת מתנה">
      <Panel title="מה קרה לטיוטות שנוצרו בטווח שנבחר?">
        <Totals totals={gifts} rows={[
          ['created','טיוטות שנוצרו'], ['saved','נשמר שינוי אחרי היצירה'],
          ['published','פורסמו לפחות פעם אחת'], ['opened','נפתחו אצל מקבל המתנה']
        ]} />
        <p className="status-line">מצב נוכחי של אתרים שנוצרו בטווח השעות שנבחר, החל מ־17.12.2026. כולל פעולות מאוחרות יותר. אתרים שנמחקו אינם נכללים.</p>
      </Panel>
      <div className="grid grid--1-1">
        <Panel title="שלבי ההכנה">
          <Totals totals={stages} rows={[
            ['who','מסך בחירת אירוע'], ['begun','התחלת יצירה'], ['name','מסך פרטי הנמען'],
            ['feel','בחירת סגנון'], ['sites','הצעות עיצוב'], ['preview','צפייה בדוגמה'],
            ['pick','בחירת עיצוב'], ['photos','שלב התמונות'], ['made','בקשה לעבור לעורך']
          ]} />
        </Panel>
        <Panel title="פעולות שאושרו בשרת">
          <Totals totals={stages} rows={[
            ['editor','אתר חדש בעורך'], ['signup','הרשמה לחשבון'], ['published','פרסום ראשון'],
            ['opened','פתיחה ראשונה'], ['answered','לב או תגובה']
          ]} />
        </Panel>
      </div>
      <p className="status-line">שתי הרשימות מסכמות ימי לוח שלמים לפי שעון ישראל, כולל היום עד עכשיו אם נבחר. <bdi>{first}</bdi>{first !== last && <> עד <bdi>{last}</bdi></>}. הפעולות יכולות לכלול גם אתרים ישנים ובדיקות. אפשר לדלג על שלבים או לחזור עליהם. הספירות אינן מספר מבקרים ייחודיים ואין ביניהן קישור אישי.</p>
    </section>
  );
}
