import {
  clickhouseError,
  clickhouseExplainTree,
  clickhouseIdent,
  clickhouseTableKind,
  firstKeyword,
  isSettingsLocked,
  parseClickhouseFailure,
  writtenRows,
} from './clickhouse-protocol';
import {
  couchDocPath,
  CouchQueryError,
  checkCouchDatabase,
  docIdFrom,
  fieldsFrom,
  mangoFrom,
  selectorFrom,
  sortFrom,
} from './couch-query';
import {
  checkLineProtocol,
  checkRfc3339,
  classifyInfluxql,
  classifyTimeRangeDelete,
  FluxCsvReader,
  fluxString,
  fluxWriteReason,
  InfluxQueryError,
  influxqlWriteReason,
} from './influx';
import {
  checkIndexName,
  decodeOffset,
  encodeOffset,
  indexPath,
  mappingFields,
  MAX_RESULT_WINDOW,
  nextOffsetCursor,
  parseVersionToken,
  searchErrorReason,
  SearchRequestError,
  versionToken,
} from './search-request';

describe('ClickHouse protocol', () => {
  it('reads an error body and keeps only the sentence', () => {
    const failure = parseClickhouseFailure(
      "Code: 60. DB::Exception: Table default.nope doesn't exist. (UNKNOWN_TABLE) (version 25.8.1.1)\n",
      '60',
    );
    expect(failure).toEqual({
      code: 60,
      message: "Table default.nope doesn't exist. (UNKNOWN_TABLE)",
    });
  });

  it('reads an error that arrived as a JSON row', () => {
    // What ClickHouse 25.8 sends with JSONCompactEachRowWithNamesAndTypes.
    const failure = parseClickhouseFailure(
      '[]\n[]\n["Code: 164. DB::Exception: panel: Cannot execute query in readonly mode. (READONLY) (version 25.8.33.6 (official build))"]\n',
      '164',
    );
    expect(failure).toEqual({
      code: 164,
      message: 'panel: Cannot execute query in readonly mode. (READONLY)',
    });
  });

  it('maps login, missing database, timeout, cancel and read-only codes', () => {
    const kind = (code: number) =>
      clickhouseError({ code, message: 'x' }).kind;
    expect([516, 192, 193].map(kind)).toEqual([
      'wrong_password',
      'wrong_password',
      'wrong_password',
    ]);
    expect(kind(81)).toBe('database_missing');
    expect(kind(159)).toBe('timeout');
    expect(kind(394)).toBe('cancelled');
    expect(kind(164)).toBe('read_only');
    expect(kind(62)).toBe('query_failed');
  });

  it('a wrong password never repeats what the server said', () => {
    const error = clickhouseError({
      code: 516,
      message: 'default: Authentication failed: password is incorrect',
    });
    expect(error.message).not.toContain('default:');
  });

  it("spots a read-only profile refusing the panel's settings", () => {
    expect(
      isSettingsLocked({
        code: 164,
        message:
          "Cannot modify 'max_execution_time' setting in readonly mode. (READONLY)",
      }),
    ).toBe(true);
    expect(
      isSettingsLocked({
        code: 164,
        message: 'Cannot execute query in readonly mode. (READONLY)',
      }),
    ).toBe(false);
  });

  it('reads written_rows from the summary header', () => {
    expect(writtenRows('{"read_rows":"0","written_rows":"3"}')).toBe(3);
    expect(writtenRows('{"written_rows":"0"}')).toBeNull();
    expect(writtenRows(undefined)).toBeNull();
    expect(writtenRows('not json')).toBeNull();
  });

  it('nests EXPLAIN PLAN steps by their indentation', () => {
    const tree = clickhouseExplainTree([
      'Expression ((Projection + Before ORDER BY))',
      '  Filter (WHERE)',
      '    ReadFromMergeTree (default.hits)',
      '  Limit',
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.label).toBe('Expression');
    expect(tree[0]?.detail).toBe('(Projection + Before ORDER BY)');
    expect(tree[0]?.children.map((c) => c.label)).toEqual(['Filter', 'Limit']);
    expect(tree[0]?.children[0]?.children[0]?.label).toBe('ReadFromMergeTree');
  });

  it('quotes names with backticks and escapes them', () => {
    expect(clickhouseIdent('a`b\\c')).toBe('`a\\`b\\\\c`');
  });

  it('sorts table engines into the kinds the screens know', () => {
    expect(clickhouseTableKind('MergeTree')).toBe('table');
    expect(clickhouseTableKind('View')).toBe('view');
    expect(clickhouseTableKind('MaterializedView')).toBe('materialized-view');
    expect(clickhouseTableKind('PostgreSQL')).toBe('foreign-table');
  });

  it('names the statement by its first word, past comments', () => {
    expect(firstKeyword('-- note\n  /* x */ insert into t values (1)')).toBe(
      'INSERT',
    );
  });
});

describe('search requests', () => {
  it.each(['_security', 'a/b', 'a b', '..', 'logs,_all', 'a?x', ''])(
    'refuses %p as an index name',
    (name) => {
      expect(() => checkIndexName(name)).toThrow(SearchRequestError);
    },
  );

  it('accepts patterns, lists and hidden indices', () => {
    expect(checkIndexName(' logs-* ')).toBe('logs-*');
    expect(indexPath('logs-*,metrics')).toBe('logs-*,metrics');
    expect(indexPath('.kibana')).toBe('.kibana');
    expect(indexPath('añb')).toBe('a%C3%B1b');
  });

  it('pages by offset and stops at the result window', () => {
    expect(decodeOffset('')).toBe(0);
    expect(decodeOffset(encodeOffset(200))).toBe(200);
    expect(() => decodeOffset(encodeOffset(MAX_RESULT_WINDOW + 1))).toThrow(
      SearchRequestError,
    );
    expect(nextOffsetCursor(0, 100, 100, 1_000)).toBe(encodeOffset(100));
    expect(nextOffsetCursor(0, 40, 100, null)).toBeNull();
    expect(nextOffsetCursor(900, 100, 100, 1_000)).toBeNull();
    expect(nextOffsetCursor(9_850, 100, 100, null)).toBeNull();
  });

  it('carries a version as seq_no:primary_term', () => {
    expect(versionToken(7, 1)).toBe('7:1');
    expect(versionToken(undefined, 1)).toBe('');
    expect(parseVersionToken('7:1')).toEqual({ seqNo: 7, primaryTerm: 1 });
    expect(parseVersionToken('7')).toBeNull();
  });

  it('lists nested mapping fields as paths', () => {
    expect(
      mappingFields({
        title: { type: 'text' },
        author: { properties: { name: { type: 'keyword' } } },
      }),
    ).toEqual(['author.name', 'title']);
  });

  it("reads the engine's reason from an error", () => {
    expect(
      searchErrorReason(
        JSON.stringify({
          error: {
            type: 'index_not_found_exception',
            reason: 'no such index [x]',
            root_cause: [{ reason: 'no such index [x]' }],
          },
        }),
      ),
    ).toEqual({ type: 'index_not_found_exception', reason: 'no such index [x]' });
    expect(searchErrorReason('<html>Bad gateway</html>').reason).toContain(
      'Bad gateway',
    );
  });
});

describe('CouchDB Mango', () => {
  it('an empty filter matches every document', () => {
    expect(selectorFrom('')).toEqual({ _id: { $gt: null } });
    expect(selectorFrom('{"type":"order"}')).toEqual({ type: 'order' });
    expect(() => selectorFrom('[1]')).toThrow(CouchQueryError);
  });

  it("turns MongoDB's sort and projection into Mango's", () => {
    expect(sortFrom('{"name":1,"age":-1}')).toEqual([
      { name: 'asc' },
      { age: 'desc' },
    ]);
    expect(sortFrom('[{"name":"desc"}]')).toEqual([{ name: 'desc' }]);
    expect(sortFrom('')).toBeUndefined();
    expect(fieldsFrom('{"email":1}')).toEqual(['_id', '_rev', 'email']);
    expect(fieldsFrom('')).toBeUndefined();
  });

  it('takes Mango as it is, or the find template, with the limit capped', () => {
    const own = mangoFrom('{"selector":{"a":1},"limit":5000}', 100);
    expect(own).toEqual({ query: { selector: { a: 1 }, limit: 101 }, limit: 100 });
    const template = mangoFrom(
      '{"filter":{},"sort":{"_id":-1},"projection":{"a":1},"limit":20}',
      100,
    );
    expect(template.query).toEqual({
      selector: { _id: { $gt: null } },
      limit: 21,
      sort: [{ _id: 'desc' }],
      fields: ['_id', '_rev', 'a'],
    });
  });

  it('reads ids and database names safely for a URL path', () => {
    expect(docIdFrom('"abc"')).toBe('abc');
    expect(() => docIdFrom('{"$oid":"x"}')).toThrow(CouchQueryError);
    expect(couchDocPath('a/b')).toBe('a%2Fb');
    expect(couchDocPath('_design/app')).toBe('_design/app');
    expect(checkCouchDatabase('_users')).toBe('_users');
    expect(() => checkCouchDatabase('Shop')).toThrow(CouchQueryError);
    expect(() => checkCouchDatabase('_session')).toThrow(CouchQueryError);
  });
});

describe('InfluxDB', () => {
  it('escapes Flux strings, interpolation included', () => {
    expect(fluxString('a"b\\c${x}')).toBe('"a\\"b\\\\c\\${x}"');
  });

  it('reads annotated CSV from several tables into one grid', () => {
    const reader = new FluxCsvReader(10);
    const lines = [
      '#datatype,string,long,dateTime:RFC3339,double,string',
      '#group,false,false,false,false,true',
      '#default,_result,,,,',
      ',result,table,_time,_value,_field',
      ',,0,2026-01-01T00:00:00Z,1.5,usage',
      ',,0,2026-01-01T00:01:00Z,2,usage',
      '',
      '#datatype,string,long,dateTime:RFC3339,boolean,string',
      '#group,false,false,false,false,true',
      '#default,_result,,,,',
      ',result,table,_time,_value,host',
      ',,1,2026-01-01T00:00:00Z,true,"web,1"',
    ];
    for (const line of lines) reader.line(line);
    expect(reader.columns).toEqual(['table', '_time', '_value', '_field', 'host']);
    expect(reader.rows).toEqual([
      [0, '2026-01-01T00:00:00Z', 1.5, 'usage', null],
      [0, '2026-01-01T00:01:00Z', 2, 'usage', null],
      [1, '2026-01-01T00:00:00Z', true, null, 'web,1'],
    ]);
  });

  it('stops at the row cap and says there is more', () => {
    const reader = new FluxCsvReader(1);
    reader.line(',result,table,_value');
    expect(reader.line(',,0,1')).toBe(true);
    expect(reader.line(',,0,2')).toBe(false);
    expect(reader.hasMore).toBe(true);
  });

  it('turns an error table into an error', () => {
    const reader = new FluxCsvReader(10);
    reader.line('#datatype,string,string');
    reader.line(',error,reference');
    expect(() => reader.line(',bucket not found,')).toThrow(InfluxQueryError);
  });

  it('refuses Flux that writes or reaches out on read-only connections', () => {
    expect(
      fluxWriteReason('from(bucket: "a") |> range(start: -1h) |> to(bucket: "b")'),
    ).toMatch(/to\(\)/);
    expect(fluxWriteReason('import "http"\nhttp.post(url: "x")')).toMatch(
      /http/,
    );
    expect(fluxWriteReason('import "influxdata/influxdb/secrets"')).toMatch(
      /secrets/,
    );
    expect(
      fluxWriteReason(
        'import "influxdata/influxdb/schema"\nschema.measurements(bucket: "to(")',
      ),
    ).toBeNull();
    expect(
      fluxWriteReason('// to(bucket: "x")\nfrom(bucket: "a") |> range(start: -1h)'),
    ).toBeNull();
  });

  it('lets InfluxQL read only with SELECT (without INTO), SHOW and EXPLAIN', () => {
    expect(influxqlWriteReason('SELECT * FROM cpu; SHOW MEASUREMENTS')).toBeNull();
    expect(influxqlWriteReason("SELECT * FROM cpu WHERE host = 'INTO'")).toBeNull();
    expect(influxqlWriteReason('SELECT * INTO copy FROM cpu')).toMatch(/INTO/);
    expect(influxqlWriteReason('SELECT 1; DROP MEASUREMENT cpu')).toMatch(/DROP/);
    // An unterminated quote hides nothing, and a long one is read in one pass.
    expect(influxqlWriteReason("SELECT * INTO copy FROM cpu WHERE host = 'web")).toMatch(/INTO/);
    expect(influxqlWriteReason(`SELECT * FROM cpu WHERE a = '${'\\\''.repeat(50_000)}`)).toBeNull();
    expect(influxqlWriteReason('SELECT * FROM cpu -- INTO copy')).toBeNull();
    expect(classifyInfluxql('DROP MEASUREMENT cpu').destructive).toBe(true);
    expect(classifyInfluxql('DELETE FROM cpu').destructive).toBe(true);
    expect(classifyInfluxql('SELECT 1').destructive).toBe(false);
  });

  it('checks line protocol before it is written', () => {
    expect(
      checkLineProtocol(
        'cpu,host=a usage=1.5 1700000000000000000\n# note\nmem free=3i\nlog msg="two words"',
      ),
    ).toBe(3);
    expect(() => checkLineProtocol('cpu')).toThrow(/Line 1/);
    expect(() => checkLineProtocol('cpu usage')).toThrow(/no field/);
    expect(() => checkLineProtocol('cpu usage=1 soon')).toThrow(/timestamp/);
    expect(() => checkLineProtocol('  \n')).toThrow(InfluxQueryError);
  });

  it('always asks before deleting a time range, and checks the times', () => {
    expect(classifyTimeRangeDelete('').destructive).toBe(true);
    expect(classifyTimeRangeDelete('_measurement="cpu"').reason).toMatch(
      /predicate/,
    );
    expect(checkRfc3339('2026-01-31T00:00:00Z', 'start')).toBe(
      '2026-01-31T00:00:00Z',
    );
    expect(() => checkRfc3339('yesterday', 'start')).toThrow(InfluxQueryError);
  });
});
