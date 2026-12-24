const fs = require("node:fs");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execute = promisify(execFile);
const { browserFailures } = require("./trackingHealth");
let discovery = { checked: 0, rows: [], error: false };

function readJson(file) {
  try {
    if (fs.statSync(file).size > 65536) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
const timestamp = (value) => {
  const n =
    typeof value === "number"
      ? value < 1e12
        ? value * 1000
        : value
      : Date.parse(value || "");
  return Number.isFinite(n) && n > 0 ? new Date(n).toISOString() : null;
};
const fresh = (value, now, age) =>
  Boolean(timestamp(value)) &&
  now - Date.parse(timestamp(value)) < age &&
  Date.parse(timestamp(value)) <= now + 60000;

async function applicationServices() {
  if (process.platform !== "linux") return { rows: [], error: false };
  if (Date.now() - discovery.checked < 60000) return discovery;
  try {
    const units = fs
      .readdirSync("/etc/systemd/system")
      .filter(
        (name) =>
          /^[a-zA-Z0-9_.@-]+\.service$/.test(name) &&
          !/^(pm2-|lawebs-(?:browser-check|health|maintenance|post-reboot)\.service$)/.test(name),
      )
      .slice(0, 100);
    if (!units.length) return { rows: [], error: false };
    const { stdout } = await execute(
      "/usr/bin/systemctl",
      [
        "show",
        ...units,
        "--property=Id,ActiveState,MainPID,WorkingDirectory,Description,Result",
      ],
      { timeout: 3000, maxBuffer: 131072 },
    );
    const services = stdout
      .trim()
      .split(/\n\s*\n/)
      .map((block) =>
        Object.fromEntries(
          block.split("\n").map((line) => {
            const i = line.indexOf("=");
            return [line.slice(0, i), line.slice(i + 1)];
          }),
        ),
      );
    const backupFailures = services
      .filter(row => row.ActiveState === "failed" && /-backup\.service$/.test(row.Id))
      .map(row => ({ unit: row.Id, memory: row.Result === "oom-kill" }));
    const rows = services
      .filter(
        (row) =>
          row.ActiveState === "active" &&
          !/-backup\.service$/.test(row.Id) &&
          Number(row.MainPID) > 0 &&
          /^\/(opt|root|var\/lib)\//.test(row.WorkingDirectory || ""),
      )
      .map((row) => ({
        unit: row.Id,
        name: String(row.Description || row.Id).slice(0, 100),
      }));
    discovery = { checked: Date.now(), rows, backupFailures, error: false };
  } catch {
    discovery = { checked: Date.now(), rows: [], error: true };
  }
  return discovery;
}

function buildOperationalHealth({
  health,
  browser,
  backup,
  reports = [],
  apps = [],
  processes = [],
  discovered = { rows: [], error: false },
  whatsapp,
  deskWhatsapp = undefined,
  alertsConfigured = true,
  pcCopiedAt = undefined,
  heartbeat = undefined,
  now = Date.now(),
}) {
  const issues = [];
  const add = (
    id,
    title,
    detail,
    severity = "warning",
    appId = null,
    diagnostics = null,
  ) => issues.push({ id, title, detail, severity, appId, diagnostics });
  const healthFresh = fresh(health?.checked, now, 30 * 60000);
  if (!healthFresh)
    add(
      "health-stale",
      "בדיקות השרת אינן עדכניות",
      "לא ניתן לאמת את מצב השרת כרגע.",
      "unknown",
    );
  if (healthFresh) {
    if (Number(health.disk_used_percent) >= 80)
      add(
        "disk",
        "האחסון מתקרב למגבלה",
        `${Number(health.disk_used_percent).toFixed(0)}% מהדיסק בשימוש`,
        Number(health.disk_used_percent) >= 90 ? "error" : "warning",
      );
    if ((health.warnings || []).some((value) => /reboot required/i.test(value)))
      add("reboot", "נדרש אתחול שרת", "לתיאום בחלון תחזוקה");
    // unattended-upgrades installs security fixes daily; still pending after two days means it stopped.
    if ((health.warnings || []).some((value) => /Security updates pending/i.test(value)))
      add("security-updates", "עדכוני אבטחה לא הותקנו", `${health.updates?.security ?? ""} עדכונים ממתינים יותר מיומיים; העדכון האוטומטי לא התקין אותם`.trim());
    const budget = (health.warnings || []).map((value) => /^Backups take ([0-9.]+) GiB, over their budget of ([0-9]+) GiB$/.exec(value)).find(Boolean);
    if (budget) add("backup-budget", "הגיבויים חורגים מהמכסה", `${budget[1]} GB בשימוש, המכסה ${budget[2]} GB`);
    const other = (health.errors || []).filter(
      (value) => !/Disk usage/.test(value),
    );
    if (other.length)
      add(
        "host-checks",
        "בדיקות השרת זיהו תקלה",
        `${other.length} בדיקות דורשות טיפול`,
        "error",
        null,
        other.slice(0, 12).map((value) => String(value).slice(0, 400)),
      );
  }
  const failedBackups = discovered.backupFailures || [];
  if (failedBackups.length) {
    const detail = failedBackups.map(({ unit, memory }) => {
      const name = unit.replace(/-backup\.service$/, "");
      return memory ? name + " (אין מספיק זיכרון)" : name;
    });
    add("backup-services", "גיבוי יישום נכשל", detail.join(" · "), "error");
  }
  const registered = new Set(
    apps.map((app) => app.systemd_unit).filter(Boolean),
  );
  const missing = (discovered.rows || []).filter(
    (row) => !registered.has(row.unit),
  );
  if (missing.length)
    add(
      "coverage",
      "יישומים אינם כלולים בניטור",
      missing.map((row) => row.name).join(" · "),
      "warning",
      null,
      missing.map((row) => row.unit),
    );
  if (discovered.error)
    add(
      "coverage-unavailable",
      "כיסוי הניטור לא נבדק",
      "בדיקת שירותי השרת אינה זמינה.",
      "unknown",
    );

  if (!alertsConfigured)
    add(
      "alert-delivery",
      "התראות דוא״ל אינן מוגדרות",
      "תקלות בשירותים לא יישלחו בדוא״ל.",
      "warning",
    );
  for (const app of apps)
    if (app.status !== "online")
      add(
        `service-${app.id}`,
        `${app.name} אינו זמין`,
        "לפי בדיקת השירות האחרונה",
        app.alerts_enabled === 0 ? "warning" : "error",
        app.id,
      );

  const seder = apps.find((app) => app.pm2_name === "seder-whatsapp");
  if (seder && seder.status === "online") {
    if (!fresh(whatsapp?.updatedAt, now, 3 * 60000))
      add(
        "seder-whatsapp",
        "חיבור WhatsApp של Seder לא אומת",
        "תהליך פעיל; אין מצב חיבור עדכני.",
        "unknown",
        seder.id,
      );
    else if (!["READY", "CONNECTED"].includes(whatsapp.status))
      add(
        "seder-whatsapp",
        "WhatsApp של Seder אינו מחובר",
        "התהליך פועל; חיבור WhatsApp דורש בדיקה.",
        "warning",
        seder.id,
      );
  }
  // Desk's gateway answers its health URL even while unlinked; only state "open" is a live connection.
  const desk = apps.find((app) => app.systemd_unit === "whatsapp-bot.service");
  if (desk && desk.status === "online" && deskWhatsapp !== undefined) {
    if (!deskWhatsapp?.state)
      add("desk-whatsapp", "חיבור WhatsApp של Desk לא אומת", "השירות פועל; מצב החיבור לא התקבל.", "unknown", desk.id);
    else if (deskWhatsapp.state !== "open")
      add("desk-whatsapp", "WhatsApp של Desk אינו מחובר", "השירות פועל; הודעות WhatsApp לא יישלחו עד לחיבור מחדש.", "warning", desk.id);
  }
  const browserFresh = fresh(browser?.checked, now, 7 * 3600000);
  const backupFresh = fresh(backup?.completed, now, 36 * 3600000);
  const browserItems = browserFailures(browser);
  const failedSites = [...new Set(browserItems.filter((item) => item.area === "site").map((item) => item.site))];
  if (!browserFresh)
    add("browser-check", "בדיקת האתרים דורשת בדיקה", "אין בדיקה אוטומטית עדכנית.", "unknown");
  else if (failedSites.length)
    add("browser-check", "בדיקת הדפדפן נכשלה באתרים", failedSites.join(", "), "error");
  else if (browserItems.some((item) => item.area === "monitor"))
    add("browser-check", "מסך במוניטור לא עבר את בדיקת הדפדפן", "האתרים עצמם עברו את הבדיקה.", "error");
  else if (browser?.errors?.length)
    // Only the checker failed: the sites were not reached, which is not a site outage.
    add("browser-check", "בדיקת הדפדפן לא הושלמה", "האתרים לא נבדקו בריצה הזו; הבדיקה תרוץ שוב בתוך שש שעות.", "warning");
  // The off-server watchdog is the only alert when the whole server stops; missing coverage stays visible.
  // GitHub schedules can start late, so its watchdog counts as present for 90 minutes.
  if (heartbeat && !heartbeat.configured && !fresh(heartbeat.watchdogAt, now, 90 * 60000))
    add("heartbeat", "אין שומר מחוץ לשרת", "שומר GitHub לא בדק בשעה וחצי האחרונות ו־Healthchecks לא הוגדר; אם השרת ייפול, רק המחשב יתריע.");
  else if (heartbeat?.configured && !fresh(heartbeat.at, now, 30 * 60000))
    add("heartbeat", "האות לשומר החיצוני לא נשלח", heartbeat.error ? `השליחה האחרונה נכשלה (${heartbeat.error}).` : "עדיין לא נשלח אות.", heartbeat.error ? "error" : "warning");
  if (!backupFresh)
    add(
      "backup",
      "אין גיבוי מתועד עדכני",
      "לא נמצא גיבוי מוצלח מ־36 השעות האחרונות.",
      "error",
    );
  // Kept although an app was writing: the snapshot's changed-while-copied.json names the files.
  const changed = Object.keys(backup?.changed_while_copied || {});
  if (changed.length)
    add("backup-changed", "תיקייה השתנתה בזמן הגיבוי", `${changed.join(" · ")}; הקבצים רשומים בתוך הגיבוי`);
  // The PC copy is the only off-server backup; undefined means the check was not available.
  if (pcCopiedAt !== undefined && !fresh(pcCopiedAt, now, 48 * 3600000))
    add(
      "backup-pc",
      "הגיבוי לא הועתק למחשב",
      pcCopiedAt
        ? `ההעתקה האחרונה למחשב: ${new Date(pcCopiedAt * 1000).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })}`
        : "לא נמצאה העתקה למחשב.",
      "warning",
    );
  const report = (type) => {
    const row = reports.find((item) => item.report_type === type);
    return {
      status: row?.status === "sent" ? "ok" : row ? "failed" : "unknown",
      checkedAt: timestamp(
        row?.sent_at ? row.sent_at.replace(" ", "T") + "Z" : null,
      ),
    };
  };
  const priorities = { 'alert-delivery': 0, 'seder-whatsapp': 1, 'desk-whatsapp': 1, coverage: 2, disk: 3, reboot: 5 };
  issues.sort(
    (a, b) =>
      ({ error: 0, warning: 1, unknown: 2 })[a.severity] -
      { error: 0, warning: 1, unknown: 2 }[b.severity] || (priorities[a.id] ?? 4) - (priorities[b.id] ?? 4),
  );
  return {
    generatedAt: new Date(now).toISOString(),
    status: !healthFresh
      ? "unknown"
      : issues.some((item) => item.severity === "error")
        ? "failed"
        : issues.length
          ? "attention"
          : "ok",
    issues,
    checks: {
      health: {
        status: healthFresh
          ? health.errors?.length
            ? "failed"
            : "ok"
          : "unknown",
        checkedAt: timestamp(health?.checked),
      },
      browser: {
        status: browserFresh
          ? browser.errors?.length
            ? "failed"
            : "ok"
          : "unknown",
        checkedAt: timestamp(browser?.checked),
      },
      backup: {
        status: backupFresh && !failedBackups.length ? "ok" : "failed",
        checkedAt: timestamp(backup?.completed),
        files: Object.keys(backup?.files || {}).length,
      },
      dailyReport: report("daily"),
      weeklyReport: report("weekly"),
    },
  };
}

// Desk's WhatsApp gateway state from its loopback health URL: only the state word is kept.
async function deskWhatsappState(url = "http://127.0.0.1:3160/health") {
  if (process.platform !== "linux") return undefined;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
    const body = await response.json();
    return { state: typeof body?.state === "string" ? body.state.slice(0, 20) : null };
  } catch {
    return { state: null };
  }
}

// Newest PC acknowledgement (seconds), null when none, undefined when unreadable.
function latestAcknowledgement(dir = "/var/lib/lawebs-maintenance/pc-acknowledgements") {
  try {
    const times = fs.readdirSync(dir).filter((name) => /^\d{8}T\d{6}Z\.json$/.test(name))
      .map((name) => fs.statSync(`${dir}/${name}`).mtimeMs / 1000);
    return times.length ? Math.max(...times) : null;
  } catch {
    return undefined;
  }
}

async function operationalHealth(db, processes) {
  const { getMailerConfig } = require("./emailReports");
  const mail = getMailerConfig();
  return buildOperationalHealth({
    health: readJson("/var/lib/lawebs-maintenance/health.json"),
    browser: readJson("/var/lib/lawebs-maintenance/browser-check.json"),
    backup: readJson("/var/lib/lawebs-maintenance/backup-status.json"),
    whatsapp: readJson("/var/lib/seder/whatsapp-status.json"),
    deskWhatsapp: await deskWhatsappState(),
    reports: db
      .prepare(
        "SELECT report_type,status,sent_at FROM email_report_deliveries ORDER BY id DESC LIMIT 30",
      )
      .all(),
    apps: db
      .prepare(
        "SELECT id,name,status,pm2_name,systemd_unit,alerts_enabled FROM apps",
      )
      .all().map(app => { if (!app.pm2_name || !processes.length) return app; const running = processes.find(item => item.name === app.pm2_name); return running?.pm2_env?.status === 'online' ? app : {...app,status:'offline'}; }),
    processes,
    discovered: await applicationServices(),
    pcCopiedAt: latestAcknowledgement(),
    heartbeat: process.platform === "linux" ? require("./heartbeat").heartbeatStatus(db) : undefined,
    alertsConfigured: Boolean(mail.apiKey && (process.env.ALERT_EMAIL_TO || mail.recipient) && mail.from && !mail.from.includes("<undefined>")),
  });
}
module.exports = { operationalHealth, buildOperationalHealth, readJson };
