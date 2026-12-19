export function runMigrations(database, migrations) {
  if (!database || typeof database.transaction !== 'function' || typeof database.get !== 'function' || typeof database.exec !== 'function') {
    throw new TypeError('Migration runner membutuhkan database adapter yang valid.');
  }
  if (!Array.isArray(migrations)) throw new TypeError('Daftar migration harus berupa array.');

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      migration_id TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);

  const seen = new Set();
  for (const migration of migrations) {
    const id = String(migration?.id ?? '').trim();
    if (!id || typeof migration.up !== 'function') throw new TypeError('Setiap migration harus memiliki id dan fungsi up().');
    if (seen.has(id)) throw new Error('Duplicate migration ID: ' + id);
    seen.add(id);

    database.transaction(() => {
      const applied = database.get('SELECT migration_id FROM schema_migrations WHERE migration_id = ?', [id]);
      if (applied) return;
      migration.up(database);
      database.exec('INSERT INTO schema_migrations (migration_id, applied_at) VALUES (?, ?)', [id, Date.now()]);
    });
  }

  return database.all('SELECT migration_id, applied_at FROM schema_migrations ORDER BY applied_at, migration_id');
}
