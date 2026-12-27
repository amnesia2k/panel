import {
  classifyMongoOperation,
  classifyRedisCommand,
  classifySql,
} from './destructive';

const destructive = (
  sql: string,
  flavour: 'postgresql' | 'mysql' | 'sqlite' = 'postgresql',
) => classifySql(sql, flavour).destructive;

describe('classifySql', () => {
  it.each([
    'DROP TABLE users',
    'drop database shop',
    'ALTER TABLE users DROP COLUMN email',
    'TRUNCATE orders',
    'DELETE FROM users',
    'delete from users -- WHERE id = 1',
    'UPDATE users SET admin = true',
    'UPDATE users SET name = (SELECT name FROM t WHERE id = 1)',
    'WITH gone AS (DELETE FROM sessions RETURNING id) SELECT count(*) FROM gone',
    'WITH x AS (SELECT 1) DELETE FROM users',
    'EXPLAIN ANALYZE DELETE FROM users',
  ])('asks before %s', (sql) => {
    expect(destructive(sql)).toBe(true);
  });

  it.each([
    'SELECT * FROM users',
    "SELECT 'DROP TABLE users' AS joke",
    'SELECT "drop" FROM t',
    'DELETE FROM users WHERE id = 1',
    'update users set name = $1 where id = $2',
    'SELECT * FROM t FOR UPDATE',
    'CREATE TABLE a (id int REFERENCES b ON DELETE CASCADE ON UPDATE CASCADE)',
    'GRANT SELECT, UPDATE ON t TO app',
    'INSERT INTO t VALUES ($$DELETE FROM users$$)',
    '/* DELETE FROM users */ SELECT 1',
    'WITH gone AS (DELETE FROM sessions WHERE expired RETURNING id) SELECT 1',
  ])('lets %s through', (sql) => {
    expect(destructive(sql)).toBe(false);
  });

  it('reads MySQL quoting and comments', () => {
    expect(
      destructive(
        'INSERT INTO t (a) VALUES (1) ON DUPLICATE KEY UPDATE a = 2',
        'mysql',
      ),
    ).toBe(false);
    expect(destructive("SELECT 'it\\'s DROP' # DELETE FROM t", 'mysql')).toBe(
      false,
    );
    expect(destructive('UPDATE `where` SET a = 1', 'mysql')).toBe(true);
    expect(destructive('DELETE FROM [users]', 'sqlite')).toBe(true);
  });

  it('says why', () => {
    expect(classifySql('TRUNCATE t', 'postgresql').reason).toMatch(/empties/);
  });
});

describe('other engines', () => {
  it('flags FLUSHDB and FLUSHALL', () => {
    expect(classifyRedisCommand(['flushall']).destructive).toBe(true);
    expect(classifyRedisCommand(['FLUSHDB', 'ASYNC']).destructive).toBe(true);
    expect(classifyRedisCommand(['DEL', 'k']).destructive).toBe(false);
  });

  it('flags drops and empty-filter deletes in MongoDB', () => {
    expect(classifyMongoOperation('drop').destructive).toBe(true);
    expect(classifyMongoOperation('deleteMany', {}).destructive).toBe(true);
    expect(classifyMongoOperation('deleteMany', { _id: 1 }).destructive).toBe(
      false,
    );
    expect(classifyMongoOperation('find').destructive).toBe(false);
  });
});
