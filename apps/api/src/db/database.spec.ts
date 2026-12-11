import { DatabaseSync } from 'node:sqlite';
import { migrate } from './database';
import { MIGRATIONS } from './migrations';

describe('migrate', () => {
  it('applies every migration once', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, MIGRATIONS);
    migrate(db, MIGRATIONS);
    const rows = db.prepare('SELECT id FROM schema_migrations').all();
    expect(rows).toHaveLength(MIGRATIONS.length);
  });

  it('rolls back a failing migration', () => {
    const db = new DatabaseSync(':memory:');
    expect(() =>
      migrate(db, [
        { id: 1, name: 'broken', sql: 'CREATE TABLE a (x); NOT SQL' },
      ]),
    ).toThrow();
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'a'",
      )
      .all();
    expect(tables).toHaveLength(0);
  });
});
