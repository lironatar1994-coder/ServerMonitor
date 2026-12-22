// Tables of the game's play log (gameLog.js). No address, name or typed text comes from the game:
// a player is a keyed hash of an anonymous browser id, and `name` is the label the owner gives here.
function initializeGameLog(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS game_players (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
            player_hash TEXT NOT NULL,
            number INTEGER NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            mine INTEGER NOT NULL DEFAULT 0,
            first_seen TEXT NOT NULL,
            last_seen TEXT NOT NULL,
            device TEXT, country TEXT, city TEXT,
            records TEXT NOT NULL DEFAULT '{}',
            UNIQUE (app_id, player_hash)
        );
        CREATE TABLE IF NOT EXISTS game_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
            player_id INTEGER NOT NULL REFERENCES game_players(id) ON DELETE CASCADE,
            run_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            started_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            mode TEXT NOT NULL, map TEXT NOT NULL, hero TEXT NOT NULL, coop TEXT NOT NULL,
            attempt INTEGER NOT NULL, wave INTEGER NOT NULL, cleared INTEGER NOT NULL,
            score INTEGER NOT NULL, kills INTEGER NOT NULL, hits INTEGER NOT NULL, seconds INTEGER NOT NULL,
            outcome TEXT NOT NULL, killer TEXT NOT NULL, input TEXT NOT NULL, build TEXT NOT NULL,
            own INTEGER NOT NULL DEFAULT 0,
            UNIQUE (app_id, run_id)
        );
        CREATE INDEX IF NOT EXISTS idx_game_runs_time ON game_runs (app_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_game_runs_player ON game_runs (player_id, started_at DESC);
        CREATE INDEX IF NOT EXISTS idx_game_players_first ON game_players (app_id, first_seen);
        CREATE TABLE IF NOT EXISTS game_waves (
            run INTEGER NOT NULL REFERENCES game_runs(id) ON DELETE CASCADE,
            wave INTEGER NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            seconds INTEGER NOT NULL, hits INTEGER NOT NULL, grade TEXT NOT NULL, result TEXT NOT NULL,
            PRIMARY KEY (run, wave)
        ) WITHOUT ROWID;
    `);
}

module.exports = { initializeGameLog };
