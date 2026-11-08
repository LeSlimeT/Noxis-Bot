const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function createDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new Database(databasePath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_title TEXT NOT NULL,
  chapter_no INTEGER NOT NULL,
  va_url TEXT NOT NULL DEFAULT '',
  drive_url TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  trad_user TEXT,
  check_user TEXT,
  clean_user TEXT,
  edit_user TEXT,
  qc_user TEXT,
  trad_pay REAL NOT NULL DEFAULT 0,
  check_pay REAL NOT NULL DEFAULT 1.20,
  clean_pay REAL NOT NULL DEFAULT 0.80,
  edit_pay REAL NOT NULL DEFAULT 1.60,
  qc_pay REAL NOT NULL DEFAULT 0.80,
  trad_done INTEGER NOT NULL DEFAULT 0,
  check_done INTEGER NOT NULL DEFAULT 0,
  clean_done INTEGER NOT NULL DEFAULT 0,
  edit_done INTEGER NOT NULL DEFAULT 0,
  qc_done INTEGER NOT NULL DEFAULT 0,
  posted_channel TEXT,
  posted_message TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(series_title COLLATE NOCASE, chapter_no)
);
CREATE TABLE IF NOT EXISTS validation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discord_user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  series_title TEXT NOT NULL,
  chapter_no INTEGER NOT NULL,
  chapter_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_validation_events_user_date ON validation_events(discord_user_id, created_at);
CREATE TABLE IF NOT EXISTS archived_series (
  series_title TEXT PRIMARY KEY COLLATE NOCASE,
  archived_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  archived_by TEXT
);
CREATE TABLE IF NOT EXISTS series_covers (
  series_title TEXT PRIMARY KEY COLLATE NOCASE,
  cover_url TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS series_channels (
  series_title TEXT PRIMARY KEY COLLATE NOCASE,
  channel_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS series_access (
  series_title TEXT PRIMARY KEY COLLATE NOCASE,
  role_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS rubis_role_permissions (
  role_id TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  allowed INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(role_id, permission_key)
);
CREATE TABLE IF NOT EXISTS rubis_user_permissions (
  user_id TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  effect TEXT NOT NULL CHECK(effect IN ('allow','deny')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, permission_key)
);
CREATE TABLE IF NOT EXISTS rubis_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  details TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS drive_emails (
  discord_user_id TEXT PRIMARY KEY,
  google_email TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS guild_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reminder_events (
  chapter_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  last_sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(chapter_id, role)
);
CREATE TABLE IF NOT EXISTS schema_migrations (
  migration_key TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

// Lier chaque validation à l'identifiant exact de sa fiche, pas seulement au numéro du chapitre.
const validationColumns = new Set(db.prepare('PRAGMA table_info(validation_events)').all().map(column => column.name));
if (!validationColumns.has('chapter_id')) db.exec('ALTER TABLE validation_events ADD COLUMN chapter_id INTEGER');
db.exec(`UPDATE validation_events SET chapter_id = (
  SELECT c.id FROM chapters c
  WHERE c.series_title = validation_events.series_title COLLATE NOCASE
    AND c.chapter_no = validation_events.chapter_no
  ORDER BY c.id DESC LIMIT 1
) WHERE chapter_id IS NULL`);

// Les tarifs ne s'affichent que lorsqu'un gestionnaire les a explicitement définis.
// Migration compatible avec les bases SQLite déjà créées.
const existingColumns = new Set(db.prepare('PRAGMA table_info(chapters)').all().map(column => column.name));
for (const [column, definition] of [['archived_at', 'TEXT'], ['archived_by', 'TEXT']]) {
  if (!existingColumns.has(column)) db.exec(`ALTER TABLE chapters ADD COLUMN ${column} ${definition}`);
}
for (const role of ['trad', 'check', 'clean', 'edit', 'qc']) {
  const column = `${role}_pay_set`;
  if (!existingColumns.has(column)) db.exec(`ALTER TABLE chapters ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
}

// Empêcher les notifications d'étape d'être envoyées plusieurs fois pour le même niveau de progression.
for (const column of ['notified_trad_check_count', 'notified_clean_edit_count']) {
  if (!existingColumns.has(column)) {
    db.exec(`ALTER TABLE chapters ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    db.exec(`UPDATE chapters SET ${column} = chapter_no`);
  }
}

// Compteurs indépendants par poste : ils progressent à chaque clic de validation.
for (const role of ['trad', 'check', 'clean', 'edit', 'qc']) {
  const column = `${role}_count`;
  if (!existingColumns.has(column)) {
    db.exec(`ALTER TABLE chapters ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    // Migration depuis les anciennes fiches où le compteur commençait au numéro du chapitre.
    db.exec(`UPDATE chapters SET ${column} = chapter_no + ${role}_done`);
  }
}

// Les validations commencent désormais à 0, indépendamment du numéro du chapitre.
// Appliquer une seule fois pour conserver le nombre de validations supplémentaires déjà réalisées.
const zeroBasedMigration = 'validation_counters_zero_based_v1';
if (!db.prepare('SELECT 1 FROM schema_migrations WHERE migration_key = ?').get(zeroBasedMigration)) {
  for (const role of ['trad', 'check', 'clean', 'edit', 'qc']) {
    db.exec(`UPDATE chapters SET ${role}_count = MAX(0, ${role}_count - chapter_no)`);
  }
  db.prepare('INSERT INTO schema_migrations (migration_key) VALUES (?)').run(zeroBasedMigration);
}

const getChapter = db.prepare('SELECT * FROM chapters WHERE series_title = ? COLLATE NOCASE AND chapter_no = ?');
const getById = db.prepare('SELECT * FROM chapters WHERE id = ?');
const insertChapter = db.prepare(`INSERT INTO chapters (series_title, chapter_no, va_url, drive_url, cover_url, trad_count, check_count, clean_count, edit_count, qc_count, notified_trad_check_count, notified_clean_edit_count)
VALUES (@series_title, @chapter_no, @va_url, @drive_url, @cover_url, 0, 0, 0, 0, 0, 0, 0)`);
const updateFields = db.prepare(`UPDATE chapters SET
series_title = @series_title, chapter_no = @chapter_no, va_url = @va_url, drive_url = @drive_url,
cover_url = @cover_url, updated_at = CURRENT_TIMESTAMP WHERE id = @id`);
const setStaff = db.prepare(`UPDATE chapters SET ${''} updated_at = CURRENT_TIMESTAMP WHERE id = @id`);

function createChapter(values) {
  const savedCover = db.prepare('SELECT cover_url FROM series_covers WHERE series_title = ? COLLATE NOCASE').get(values.series_title);
  const chapterValues = { ...values, cover_url: values.cover_url || savedCover?.cover_url || '' };
  insertChapter.run(chapterValues);
  return getChapter.get(values.series_title, values.chapter_no);
}
function setSeriesCover(title, coverUrl) {
  db.prepare(`INSERT INTO series_covers (series_title, cover_url) VALUES (?, ?) ON CONFLICT(series_title) DO UPDATE SET cover_url = excluded.cover_url, updated_at = CURRENT_TIMESTAMP`).run(title, coverUrl);
  db.prepare('UPDATE chapters SET cover_url = ?, updated_at = CURRENT_TIMESTAMP WHERE series_title = ? COLLATE NOCASE').run(coverUrl, title);
  return db.prepare('SELECT * FROM chapters WHERE series_title = ? COLLATE NOCASE ORDER BY chapter_no DESC').all(title);
}
function createNextChapter(sourceId) {
  const source = getById.get(sourceId);
  if (!source) throw new Error('Fiche source introuvable.');
  const nextNo = source.chapter_no + 1;
  const existing = getChapter.get(source.series_title, nextNo);
  if (existing) throw new Error('Le chapitre suivant existe déjà.');
  insertChapter.run({ series_title: source.series_title, chapter_no: nextNo, va_url: source.va_url, drive_url: source.drive_url, cover_url: source.cover_url });
  const created = getChapter.get(source.series_title, nextNo);
  // Reprendre les membres et tarifs configurés, mais repartir avec toutes les validations à zéro.
  for (const role of ['trad', 'check', 'clean', 'edit', 'qc']) {
    const user = source[`${role}_user`];
    const pay = source[`${role}_pay`];
    const paySet = source[`${role}_pay_set`] || 0;
    db.prepare(`UPDATE chapters SET ${role}_user = ?, ${role}_pay = ?, ${role}_pay_set = ? WHERE id = ?`).run(user, pay, paySet, created.id);
  }
  return getById.get(created.id);
}
function updateChapter(id, values) {
  updateFields.run({ ...values, id });
  return getById.get(id);
}
function assignStaff(id, role, userId, pay) {
  const allowed = { trad: 'trad_user', check: 'check_user', clean: 'clean_user', edit: 'edit_user', qc: 'qc_user' };
  if (!allowed[role]) throw new Error('Poste inconnu.');
  const assignments = [];
  const params = { id };
  if (userId !== undefined) {
    assignments.push(`${allowed[role]} = @userId`);
    params.userId = userId;
  }
  if (pay !== undefined && pay !== null) {
    const payColumn = `${role}_pay`;
    assignments.push(`${payColumn} = @pay`);
    assignments.push(`${role}_pay_set = 1`);
    params.pay = pay;
  }
  if (!assignments.length) return getById.get(id);
  db.prepare(`UPDATE chapters SET ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = @id`).run(params);
  return getById.get(id);
}
function removeStaff(id, role) {
  const allowed = { trad: 'trad_user', check: 'check_user', clean: 'clean_user', edit: 'edit_user', qc: 'qc_user' };
  if (!allowed[role]) throw new Error('Poste inconnu.');
  db.prepare(`UPDATE chapters SET ${allowed[role]} = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(id);
  return getById.get(id);
}
function markDone(id, role, done = 1) {
  const allowed = { trad: 'trad_done', check: 'check_done', clean: 'clean_done', edit: 'edit_done', qc: 'qc_done' };
  if (!allowed[role]) throw new Error('Poste inconnu.');
  db.prepare(`UPDATE chapters SET ${allowed[role]} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(done, id);
  return getById.get(id);
}
function incrementRoleCount(id, role, amount = 1) {
  const allowed = new Set(['trad', 'check', 'clean', 'edit', 'qc']);
  if (!allowed.has(role)) throw new Error('Poste inconnu.');
  db.prepare(`UPDATE chapters SET ${role}_count = ${role}_count + ?, ${role}_done = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(amount, id);
  return getById.get(id);
}
function decrementRoleCount(id, role, amount = 1) {
  const allowed = new Set(['trad', 'check', 'clean', 'edit', 'qc']);
  if (!allowed.has(role)) throw new Error('Poste inconnu.');
  const chapter = getById.get(id);
  if (!chapter) throw new Error('Fiche introuvable.');
  const floor = 0;
  const current = Number(chapter[`${role}_count`] ?? 0);
  const next = Math.max(floor, current - Math.max(1, Number(amount) || 1));
  const tradCheck = Math.min(Number(chapter.trad_count ?? 0), Number(chapter.check_count ?? 0));
  const cleanEdit = Math.min(Number(chapter.clean_count ?? 0), Number(chapter.edit_count ?? 0));
  db.prepare(`UPDATE chapters SET ${role}_count = ?, ${role}_done = CASE WHEN ? > ? THEN 1 ELSE 0 END, notified_trad_check_count = MIN(notified_trad_check_count, ?), notified_clean_edit_count = MIN(notified_clean_edit_count, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
    .run(next, next, floor, tradCheck, cleanEdit, id);
  return getById.get(id);
}
function recordValidationEvent(userId, role, seriesTitle, chapterNo, chapterId = null) {
  if (!userId || !['trad','check','clean','edit','qc'].includes(role)) return;
  db.prepare('INSERT INTO validation_events (discord_user_id, role, series_title, chapter_no, chapter_id) VALUES (?, ?, ?, ?, ?)').run(String(userId), role, String(seriesTitle), Number(chapterNo), chapterId == null ? null : Number(chapterId));
}
function listValidationSeries() {
  return db.prepare(`SELECT series_title, COUNT(*) AS total FROM validation_events GROUP BY series_title COLLATE NOCASE ORDER BY series_title COLLATE NOCASE LIMIT 25`).all();
}
function listValidationRoles(seriesTitle) {
  return db.prepare(`SELECT role, COUNT(*) AS total
    FROM validation_events
    WHERE series_title = ? COLLATE NOCASE
      AND role IN ('trad','check','clean','edit','qc')
    GROUP BY role
    ORDER BY CASE role WHEN 'trad' THEN 1 WHEN 'check' THEN 2 WHEN 'clean' THEN 3 WHEN 'edit' THEN 4 WHEN 'qc' THEN 5 ELSE 6 END`).all(String(seriesTitle));
}
function listValidationChaptersByRole(seriesTitle, role) {
  return db.prepare(`SELECT c.id AS chapter_id, c.chapter_no, COUNT(v.id) AS total
    FROM chapters c
    INNER JOIN validation_events v
      ON v.series_title = c.series_title COLLATE NOCASE
      AND v.chapter_no = c.chapter_no
      AND v.role = ?
    WHERE c.series_title = ? COLLATE NOCASE
      AND c.archived_at IS NULL
    GROUP BY c.id, c.chapter_no
    ORDER BY c.chapter_no DESC
    LIMIT 25`).all(String(role), String(seriesTitle));
}
function listValidationChapters(seriesTitle) {
  return db.prepare(`SELECT c.id AS chapter_id, c.chapter_no, COUNT(v.id) AS total
    FROM chapters c INNER JOIN validation_events v ON (v.chapter_id = c.id OR (v.chapter_id IS NULL AND v.series_title = c.series_title COLLATE NOCASE AND v.chapter_no = c.chapter_no))
    WHERE c.series_title = ? COLLATE NOCASE AND c.archived_at IS NULL
    GROUP BY c.id, c.chapter_no HAVING COUNT(v.id) > 0 ORDER BY c.chapter_no DESC, c.id DESC LIMIT 25`).all(String(seriesTitle));
}
function listValidationEvents(seriesTitle, chapterNo) {
  return db.prepare(`SELECT id, discord_user_id, role, series_title, chapter_no, chapter_id, created_at FROM validation_events WHERE series_title = ? COLLATE NOCASE AND chapter_no = ? ORDER BY id DESC LIMIT 25`).all(String(seriesTitle), Number(chapterNo));
}
function listValidationEventsByChapterId(chapterId) {
  return db.prepare(`SELECT id, discord_user_id, role, series_title, chapter_no, chapter_id, created_at FROM validation_events WHERE chapter_id = ? OR (chapter_id IS NULL AND series_title = (SELECT series_title FROM chapters WHERE id = ?) COLLATE NOCASE AND chapter_no = (SELECT chapter_no FROM chapters WHERE id = ?)) ORDER BY id DESC LIMIT 25`).all(Number(chapterId), Number(chapterId), Number(chapterId));
}
function removeValidationEvent(eventId) {
  const tx = db.transaction((id) => {
    const event = db.prepare('SELECT * FROM validation_events WHERE id = ?').get(Number(id));
    if (!event) return { ok: false, reason: 'not_found' };
    if (!['trad', 'check', 'clean', 'edit', 'qc'].includes(event.role)) return { ok: false, reason: 'invalid_role', event };
    const chapter = event.chapter_id ? getById.get(Number(event.chapter_id)) : db.prepare('SELECT * FROM chapters WHERE series_title = ? COLLATE NOCASE AND chapter_no = ? ORDER BY id DESC LIMIT 1').get(event.series_title, event.chapter_no);
    db.prepare('DELETE FROM validation_events WHERE id = ?').run(Number(id));
    if (!chapter) return { ok: true, event, chapter: null, counterUpdated: false };
    const current = Number(chapter[`${event.role}_count`] ?? 0);
    if (current <= 0) return { ok: true, event, chapter: getById.get(chapter.id), counterUpdated: false };
    const next = current - 1;
    const tradCheck = Math.min(Number(chapter.trad_count ?? 0), Number(chapter.check_count ?? 0));
    const cleanEdit = Math.min(Number(chapter.clean_count ?? 0), Number(chapter.edit_count ?? 0));
    db.prepare(`UPDATE chapters SET ${event.role}_count = ?, ${event.role}_done = CASE WHEN ? > 0 THEN 1 ELSE 0 END, notified_trad_check_count = MIN(notified_trad_check_count, ?), notified_clean_edit_count = MIN(notified_clean_edit_count, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(next, next, tradCheck, cleanEdit, chapter.id);
    return { ok: true, event, chapter: getById.get(chapter.id), counterUpdated: true };
  });
  return tx(Number(eventId));
}
function getMemberStats(userId) {
  return db.prepare(`SELECT role, COUNT(*) AS total, SUM(CASE WHEN created_at >= datetime('now','start of month') THEN 1 ELSE 0 END) AS month_total, SUM(CASE WHEN created_at >= datetime('now','-7 days') THEN 1 ELSE 0 END) AS week_total FROM validation_events WHERE discord_user_id = ? GROUP BY role`).all(String(userId));
}
function getMemberSeriesStats(userId) {
  return db.prepare('SELECT series_title, role, COUNT(*) AS total FROM validation_events WHERE discord_user_id = ? GROUP BY series_title COLLATE NOCASE, role ORDER BY series_title COLLATE NOCASE').all(String(userId));
}
function getStatsRanking(period = 'all', limit = 10) {
  const where = period === 'month' ? `WHERE created_at >= datetime('now','start of month')` : period === 'week' ? `WHERE created_at >= datetime('now','-7 days')` : '';
  return db.prepare(`SELECT discord_user_id, COUNT(*) AS total, SUM(role='trad') AS trad, SUM(role='check') AS check_count, SUM(role='clean') AS clean, SUM(role='edit') AS edit, SUM(role='qc') AS qc FROM validation_events ${where} GROUP BY discord_user_id ORDER BY total DESC, discord_user_id LIMIT ?`).all(Math.max(1, Math.min(1000, Number(limit) || 10)));
}
function setPostedMessage(id, channelId, messageId) {
  db.prepare('UPDATE chapters SET posted_channel = ?, posted_message = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(channelId, messageId, id);
}
function listChapters() {
  return db.prepare('SELECT id, series_title, chapter_no FROM chapters WHERE archived_at IS NULL AND series_title NOT IN (SELECT series_title FROM archived_series) ORDER BY series_title COLLATE NOCASE, chapter_no DESC LIMIT 25').all();
}
function listChaptersForSeries(title, query = '') {
  const term = `%${String(query).replace(/[%_]/g, '')}%`;
  return db.prepare('SELECT chapter_no FROM chapters WHERE series_title = ? COLLATE NOCASE AND archived_at IS NULL AND CAST(chapter_no AS TEXT) LIKE ? ORDER BY chapter_no DESC LIMIT 25').all(String(title || '').trim(), term);
}
function listSeries(query = '') {
  const term = `%${String(query).replace(/[%_]/g, '')}%`;
  return db.prepare(`SELECT series_title, MAX(chapter_no) AS latest_chapter, COUNT(*) AS chapter_count FROM chapters WHERE archived_at IS NULL AND series_title NOT IN (SELECT series_title FROM archived_series) AND series_title LIKE ? COLLATE NOCASE GROUP BY series_title ORDER BY series_title COLLATE NOCASE LIMIT 25`).all(term);
}
function listSeriesNames() {
  return db.prepare('SELECT series_title, MAX(chapter_no) AS latest_chapter, COUNT(*) AS chapter_count FROM chapters WHERE archived_at IS NULL AND series_title NOT IN (SELECT series_title FROM archived_series) GROUP BY series_title COLLATE NOCASE ORDER BY series_title COLLATE NOCASE').all();
}
function archiveChapter(id, actorId) {
  const chapter = getById.get(Number(id));
  if (!chapter) throw new Error('Chapitre introuvable.');
  if (chapter.archived_at) throw new Error('Ce chapitre est déjà archivé.');
  db.prepare('UPDATE chapters SET archived_at = CURRENT_TIMESTAMP, archived_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(String(actorId), Number(id));
  return getById.get(Number(id));
}
function restoreChapter(id) {
  const chapter = getById.get(Number(id));
  if (!chapter) throw new Error('Chapitre introuvable.');
  db.prepare('UPDATE chapters SET archived_at = NULL, archived_by = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(Number(id));
  return getById.get(Number(id));
}
function deleteChapter(id) {
  const chapter = getById.get(Number(id));
  if (!chapter) throw new Error('Fiche introuvable.');
  const remove = db.transaction(() => {
    db.prepare('DELETE FROM reminder_events WHERE chapter_id = ?').run(Number(id));
    db.prepare('DELETE FROM validation_events WHERE chapter_id = ? OR (chapter_id IS NULL AND series_title = ? COLLATE NOCASE AND chapter_no = ?)').run(Number(id), chapter.series_title, chapter.chapter_no);
    db.prepare('DELETE FROM chapters WHERE id = ?').run(Number(id));
    const remaining = db.prepare('SELECT COUNT(*) AS total FROM chapters WHERE series_title = ? COLLATE NOCASE').get(chapter.series_title).total;
    if (!remaining) {
      db.prepare('DELETE FROM archived_series WHERE series_title = ? COLLATE NOCASE').run(chapter.series_title);
      db.prepare('DELETE FROM series_covers WHERE series_title = ? COLLATE NOCASE').run(chapter.series_title);
      db.prepare('DELETE FROM series_channels WHERE series_title = ? COLLATE NOCASE').run(chapter.series_title);
      db.prepare('DELETE FROM series_access WHERE series_title = ? COLLATE NOCASE').run(chapter.series_title);
    }
    return { ...chapter, remaining_chapters: remaining };
  });
  return remove();
}
function archiveSeries(title, actorId) {
  const name = String(title || '').trim();
  if (!name) throw new Error('Nom de série invalide.');
  const count = db.prepare('SELECT COUNT(*) AS total FROM chapters WHERE series_title = ? COLLATE NOCASE').get(name).total;
  if (!count) throw new Error('Série introuvable.');
  db.prepare('INSERT INTO archived_series(series_title, archived_by) VALUES(?, ?) ON CONFLICT(series_title) DO UPDATE SET archived_at=CURRENT_TIMESTAMP, archived_by=excluded.archived_by').run(name, String(actorId));
  return { series_title: name, chapter_count: count };
}
function restoreSeries(title) {
  const name = String(title || '').trim();
  db.prepare('DELETE FROM archived_series WHERE series_title = ? COLLATE NOCASE').run(name);
  return db.prepare('SELECT COUNT(*) AS total FROM chapters WHERE series_title = ? COLLATE NOCASE').get(name).total;
}
function listArchivedItems() {
  const series = db.prepare('SELECT series_title, archived_at, archived_by, (SELECT COUNT(*) FROM chapters c WHERE c.series_title = archived_series.series_title) AS chapter_count FROM archived_series ORDER BY archived_at DESC LIMIT 12').all().map(x => ({ kind: 'series', ...x }));
  const chapters = db.prepare('SELECT id, series_title, chapter_no, archived_at, archived_by FROM chapters WHERE archived_at IS NOT NULL AND series_title NOT IN (SELECT series_title FROM archived_series) ORDER BY archived_at DESC LIMIT 13').all().map(x => ({ kind: 'chapter', ...x }));
  return [...series, ...chapters].sort((a,b) => String(b.archived_at).localeCompare(String(a.archived_at))).slice(0,25);
}
function getLatestChapter(title) {
  return db.prepare('SELECT * FROM chapters WHERE series_title = ? COLLATE NOCASE ORDER BY chapter_no DESC LIMIT 1').get(title);
}
function renameSeries(oldTitle, newTitle) {
  const oldName = String(oldTitle || '').trim();
  const newName = String(newTitle || '').trim();
  if (!oldName || !newName) throw new Error('Le nom de la série est obligatoire.');
  if (oldName.toLowerCase() === newName.toLowerCase()) return getLatestChapter(oldName);
  const exists = db.prepare('SELECT 1 FROM chapters WHERE series_title = ? COLLATE NOCASE LIMIT 1').get(newName);
  if (exists) throw new Error('Une série porte déjà ce nom.');
  const tx = db.transaction(() => {
    db.prepare('UPDATE chapters SET series_title = ?, updated_at = CURRENT_TIMESTAMP WHERE series_title = ? COLLATE NOCASE').run(newName, oldName);
    db.prepare('UPDATE series_covers SET series_title = ?, updated_at = CURRENT_TIMESTAMP WHERE series_title = ? COLLATE NOCASE').run(newName, oldName);
    db.prepare('UPDATE series_channels SET series_title = ?, updated_at = CURRENT_TIMESTAMP WHERE series_title = ? COLLATE NOCASE').run(newName, oldName);
    db.prepare('UPDATE series_access SET series_title = ?, updated_at = CURRENT_TIMESTAMP WHERE series_title = ? COLLATE NOCASE').run(newName, oldName);
  });
  tx();
  return getLatestChapter(newName);
}
function setSeriesChannel(title, channelId) {
  db.prepare(`INSERT INTO series_channels (series_title, channel_id) VALUES (?, ?) ON CONFLICT(series_title) DO UPDATE SET channel_id = excluded.channel_id, updated_at = CURRENT_TIMESTAMP`).run(title, channelId);
  return { series_title: title, channel_id: channelId };
}
function getSeriesByChannel(channelId) {
  return db.prepare('SELECT series_title FROM series_channels WHERE channel_id = ?').get(channelId);
}
function getSeriesChannel(title) {
  return db.prepare('SELECT series_title, channel_id FROM series_channels WHERE series_title = ? COLLATE NOCASE').get(title) || null;
}
function setSeriesAccess(title, roleId, channelId) {
  db.prepare(`INSERT INTO series_access (series_title, role_id, channel_id) VALUES (?, ?, ?) ON CONFLICT(series_title) DO UPDATE SET role_id = excluded.role_id, channel_id = excluded.channel_id, updated_at = CURRENT_TIMESTAMP`).run(title, roleId, channelId);
  return { series_title: title, role_id: roleId, channel_id: channelId };
}
function getSeriesAccess(title) {
  return db.prepare('SELECT series_title, role_id, channel_id FROM series_access WHERE series_title = ? COLLATE NOCASE').get(title) || null;
}
function listSeriesAccess() {
  return db.prepare('SELECT series_title, role_id, channel_id FROM series_access ORDER BY series_title COLLATE NOCASE').all();
}
function setNotificationChannel(group, channelId) {
  const allowed = { trad_check: 'notification_trad_check_channel_id', clean_edit: 'notification_clean_edit_channel_id' };
  const key = allowed[group];
  if (!key) throw new Error('Groupe de notification inconnu.');
  if (!channelId) { db.prepare('DELETE FROM guild_settings WHERE setting_key = ?').run(key); return; }
  db.prepare(`INSERT INTO guild_settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = CURRENT_TIMESTAMP`).run(key, channelId);
}
function getNotificationChannel(group) {
  const allowed = { trad_check: 'notification_trad_check_channel_id', clean_edit: 'notification_clean_edit_channel_id' };
  const key = allowed[group];
  if (!key) return null;
  const saved = db.prepare('SELECT setting_value FROM guild_settings WHERE setting_key = ?').get(key)?.setting_value;
  if (saved) return saved;
  // Compatibilité avec les anciennes configurations par poste.
  const legacy = group === 'trad_check' ? ['notification_trad_channel_id','notification_check_channel_id'] : ['notification_clean_channel_id','notification_edit_channel_id','notification_qc_channel_id'];
  for (const legacyKey of legacy) {
    const value = db.prepare('SELECT setting_value FROM guild_settings WHERE setting_key = ?').get(legacyKey)?.setting_value;
    if (value) return value;
  }
  return null;
}

function markMilestoneNotified(id, milestone, count) {
  const allowed = { trad_check: 'notified_trad_check_count', clean_edit: 'notified_clean_edit_count' };
  const column = allowed[milestone];
  if (!column) throw new Error('Étape de notification inconnue.');
  db.prepare(`UPDATE chapters SET ${column} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND ${column} < ?`).run(count, id, count);
}
function setDriveEmail(discordUserId, googleEmail) {
  db.prepare(`INSERT INTO drive_emails (discord_user_id, google_email) VALUES (?, ?) ON CONFLICT(discord_user_id) DO UPDATE SET google_email = excluded.google_email, updated_at = CURRENT_TIMESTAMP`).run(discordUserId, googleEmail);
}
function getDriveEmail(discordUserId) {
  return db.prepare('SELECT google_email FROM drive_emails WHERE discord_user_id = ?').get(discordUserId)?.google_email || null;
}
function setRolePermission(roleId, permissionKey, allowed = true) {
  db.prepare(`INSERT INTO rubis_role_permissions(role_id, permission_key, allowed) VALUES(?, ?, ?)
    ON CONFLICT(role_id, permission_key) DO UPDATE SET allowed=excluded.allowed, updated_at=CURRENT_TIMESTAMP`).run(String(roleId), String(permissionKey), allowed ? 1 : 0);
}
function listRolePermissions(roleId) {
  return db.prepare('SELECT permission_key, allowed FROM rubis_role_permissions WHERE role_id = ? ORDER BY permission_key').all(String(roleId));
}
function setUserPermission(userId, permissionKey, effect) {
  if (!['allow', 'deny'].includes(effect)) throw new Error('Effet de permission invalide.');
  db.prepare(`INSERT INTO rubis_user_permissions(user_id, permission_key, effect) VALUES(?, ?, ?)
    ON CONFLICT(user_id, permission_key) DO UPDATE SET effect=excluded.effect, updated_at=CURRENT_TIMESTAMP`).run(String(userId), String(permissionKey), effect);
}
function listUserPermissions(userId) {
  return db.prepare('SELECT permission_key, effect FROM rubis_user_permissions WHERE user_id = ? ORDER BY permission_key').all(String(userId));
}
function removeUserPermission(userId, permissionKey) {
  return db.prepare('DELETE FROM rubis_user_permissions WHERE user_id = ? AND permission_key = ?').run(String(userId), String(permissionKey)).changes > 0;
}
function clearUserPermissions(userId, permissionKeys = null) {
  if (Array.isArray(permissionKeys) && permissionKeys.length) {
    const stmt = db.prepare('DELETE FROM rubis_user_permissions WHERE user_id = ? AND permission_key = ?');
    const tx = db.transaction(() => permissionKeys.forEach(key => stmt.run(String(userId), String(key))));
    return tx();
  }
  return db.prepare('DELETE FROM rubis_user_permissions WHERE user_id = ?').run(String(userId)).changes;
}
function logAdminAction(actorId, action, targetId = null, details = '') {
  db.prepare('INSERT INTO rubis_audit_log(actor_id, action, target_id, details) VALUES(?, ?, ?, ?)').run(String(actorId), String(action), targetId ? String(targetId) : null, String(details).slice(0, 1000));
}
function listAuditLogs(limit = 20) {
  return db.prepare('SELECT * FROM rubis_audit_log ORDER BY id DESC LIMIT ?').all(Math.max(1, Math.min(100, Number(limit) || 20)));
}

function getMemberAssignments(userId) {
  const columns = [
    ['trad_user', 'Traduction'], ['check_user', 'Check'], ['clean_user', 'Clean'],
    ['edit_user', 'Édition'], ['qc_user', 'QC']
  ];
  const rows = [];
  for (const [column, label] of columns) {
    const found = db.prepare(`SELECT id, series_title, chapter_no, updated_at FROM chapters WHERE ${column} = ? ORDER BY series_title COLLATE NOCASE, chapter_no DESC`).all(String(userId));
    for (const row of found) rows.push({ ...row, role_label: label, role_key: column.replace('_user', '') });
  }
  return rows.sort((a, b) => a.series_title.localeCompare(b.series_title, 'fr') || b.chapter_no - a.chapter_no);
}
function removeMemberAssignments(userId, seriesTitle = null) {
  const columns = ['trad_user', 'check_user', 'clean_user', 'edit_user', 'qc_user'];
  const changed = [];
  const tx = db.transaction(() => {
    for (const column of columns) {
      const sql = seriesTitle
        ? `SELECT id FROM chapters WHERE ${column} = ? AND series_title = ? COLLATE NOCASE`
        : `SELECT id FROM chapters WHERE ${column} = ?`;
      const rows = seriesTitle
        ? db.prepare(sql).all(String(userId), String(seriesTitle))
        : db.prepare(sql).all(String(userId));
      for (const row of rows) {
        db.prepare(`UPDATE chapters SET ${column} = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(row.id);
        const chapter = getById.get(row.id);
        if (chapter && !changed.some(item => item.id === chapter.id)) changed.push(chapter);
      }
    }
  });
  tx();
  return changed;
}
function getMemberValidationSummary(userId) {
  return db.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN created_at >= datetime('now','-7 days') THEN 1 ELSE 0 END) AS week_total,
    SUM(CASE WHEN created_at >= datetime('now','start of month') THEN 1 ELSE 0 END) AS month_total
    FROM validation_events WHERE discord_user_id = ?`).get(String(userId)) || { total: 0, week_total: 0, month_total: 0 };
}
function listTeamMemberIds() {
  const ids = new Set();
  for (const column of ['trad_user', 'check_user', 'clean_user', 'edit_user', 'qc_user']) {
    for (const row of db.prepare(`SELECT DISTINCT ${column} AS user_id FROM chapters WHERE ${column} IS NOT NULL AND ${column} != ''`).all()) ids.add(row.user_id);
  }
  for (const row of db.prepare('SELECT DISTINCT discord_user_id AS user_id FROM validation_events').all()) ids.add(row.user_id);
  return [...ids];
}

function getLatestAssignedStaff(title) {
  const chapter = getLatestChapter(title);
  if (!chapter) return [];
  return [...new Set(['trad_user', 'check_user', 'clean_user', 'edit_user', 'qc_user'].map(key => chapter[key]).filter(Boolean))];
}
  return { db, getChapter, getById, createChapter, createNextChapter, archiveChapter, restoreChapter, deleteChapter, archiveSeries, restoreSeries, listArchivedItems, setSeriesCover, updateChapter, assignStaff, removeStaff, markDone, incrementRoleCount, decrementRoleCount, setPostedMessage, listChapters, listChaptersForSeries, listSeries, listSeriesNames, getLatestChapter, setSeriesChannel, getSeriesByChannel, getSeriesChannel, setSeriesAccess, getSeriesAccess, listSeriesAccess, renameSeries, setDriveEmail, getDriveEmail, getLatestAssignedStaff, getMemberAssignments, removeMemberAssignments, getMemberValidationSummary, listTeamMemberIds, setNotificationChannel, getNotificationChannel, markMilestoneNotified, recordValidationEvent, listValidationSeries, listValidationRoles, listValidationChaptersByRole, listValidationChapters, listValidationEvents, listValidationEventsByChapterId, removeValidationEvent, getMemberStats, getMemberSeriesStats, getStatsRanking, setRolePermission, listRolePermissions, setUserPermission, listUserPermissions, removeUserPermission, clearUserPermissions, logAdminAction, listAuditLogs };
}

// Une base SQLite indépendante par serveur Discord. Le premier serveur utilisé
// récupère l'ancienne base rubis.sqlite, si elle existe, pour conserver ses données.
const dataDir = path.join(__dirname, '..', 'data');
const guildDir = path.join(dataDir, 'guilds');
const cache = new Map();
function getDatabaseForGuild(guildId) {
  if (!guildId) throw new Error('Cette commande doit être utilisée dans un serveur Discord.');
  const key = String(guildId);
  if (cache.has(key)) return cache.get(key);
  fs.mkdirSync(guildDir, { recursive: true });
  const dbPath = path.join(guildDir, `${key}.sqlite`);
  const marker = path.join(guildDir, '.legacy-migrated');
  const legacyPath = path.join(dataDir, 'rubis.sqlite');
  if (!fs.existsSync(marker)) {
    if (!fs.existsSync(dbPath) && fs.existsSync(legacyPath)) fs.copyFileSync(legacyPath, dbPath);
    fs.writeFileSync(marker, `Migration legacy vérifiée pour le serveur ${key}\n`, 'utf8');
  }
  const instance = createDatabase(dbPath);
  // Archive lisible des fiches créées, en complément de la base SQLite principale.
  const fichesRoot = path.join(dataDir, 'fiches', key);
  const safeName = value => String(value || 'serie').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'serie';
  const exportFiches = () => {
    fs.mkdirSync(fichesRoot, { recursive: true });
    const rows = instance.db.prepare('SELECT * FROM chapters ORDER BY series_title COLLATE NOCASE, chapter_no').all();
    const activeFiles = new Set();
    for (const row of rows) {
      const folder = path.join(fichesRoot, safeName(row.series_title));
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, `chapitre-${row.chapter_no}.json`);
      activeFiles.add(file);
      fs.writeFileSync(file, JSON.stringify(row, null, 2) + '\n', 'utf8');
    }
    // Les anciennes fiches renommées/supprimées ne restent pas dans l'archive.
    const walk = dir => { if (!fs.existsSync(dir)) return; for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); try { if (!fs.readdirSync(full).length) fs.rmdirSync(full); } catch (_) {} }
      else if (entry.name.endsWith('.json') && !activeFiles.has(full)) { try { fs.unlinkSync(full); } catch (_) {} }
    }};
    walk(fichesRoot);
  };
  fs.mkdirSync(path.join(dataDir, 'couvertures-series', key), { recursive: true });
  const mutators = new Set(['createChapter', 'createNextChapter', 'setSeriesCover', 'updateChapter', 'assignStaff', 'removeStaff', 'markDone', 'incrementRoleCount', 'decrementRoleCount', 'setPostedMessage', 'renameSeries', 'archiveChapter', 'restoreChapter', 'deleteChapter', 'archiveSeries', 'restoreSeries']);
  for (const name of mutators) {
    if (typeof instance[name] !== 'function') continue;
    const original = instance[name];
    instance[name] = (...args) => { const result = original(...args); exportFiches(); return result; };
  }
  exportFiches();
  cache.set(key, instance);
  return instance;
}
module.exports = getDatabaseForGuild;
