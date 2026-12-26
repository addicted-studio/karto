import Database from 'better-sqlite3'

export interface IndexedDocument {
  path: string
  body: string
}

export function openDatabase(filename: string): Database.Database {
  return new Database(filename)
}

export function sqliteVersion(db: Database.Database): string {
  const row = db.prepare('SELECT sqlite_version() AS version').get() as { version: string }
  return row.version
}

export function fts5Enabled(db: Database.Database): boolean {
  const row = db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get() as { enabled: number }
  return row.enabled === 1
}

export function indexDocuments(db: Database.Database, documents: IndexedDocument[]): void {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS documents USING fts5(path UNINDEXED, body, tokenize = 'unicode61')`)
  const insert = db.prepare('INSERT INTO documents (path, body) VALUES (?, ?)')
  const write = db.transaction((rows: IndexedDocument[]) => {
    for (const row of rows) insert.run(row.path, row.body)
  })
  write(documents)
}

export function searchDocuments(db: Database.Database, query: string): string[] {
  const rows = db.prepare('SELECT path FROM documents WHERE documents MATCH ? ORDER BY path').all(query) as Array<{ path: string }>
  return rows.map((row) => row.path)
}
