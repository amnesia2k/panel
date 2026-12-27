import { CellCollector, toCell } from './cells';
import { csvCell, csvRow, jsonRow, jsonRowKeys } from './export-format';

describe('toCell', () => {
  it('keeps plain values and stringifies the rest', () => {
    expect(toCell(5).cell).toBe(5);
    expect(toCell(true).cell).toBe(true);
    expect(toCell(null).cell).toBeNull();
    expect(toCell(10n).cell).toBe('10');
    expect(toCell(new Date('2026-01-02T03:04:05Z')).cell).toBe(
      '2026-01-02T03:04:05.000Z',
    );
    expect(toCell({ a: 1 }).cell).toBe('{"a":1}');
    expect(toCell(Buffer.from([0xde, 0xad])).cell).toBe('\\xdead');
    expect(toCell(Number.NaN).cell).toBe('NaN');
  });

  it('cuts long values and says so', () => {
    expect(toCell('abcdef', 4)).toEqual({ cell: 'abcd', truncated: true });
    expect(toCell(Buffer.alloc(10), 6)).toEqual({
      cell: '\\x0000',
      truncated: true,
    });
  });

  it('records which cells were cut', () => {
    const collector = new CellCollector(3);
    collector.add(['ab', 'abcd']);
    collector.add([1, null]);
    expect(collector.rows).toEqual([
      ['ab', 'abc'],
      [1, null],
    ]);
    expect(collector.truncated).toEqual([[0, 1]]);
  });
});

describe('export format', () => {
  it('quotes CSV cells that need it and defuses formulas', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
    expect(csvRow(['x', 1, null])).toBe('x,1,\r\n');
  });

  it('writes JSON rows with unique keys', () => {
    const keys = jsonRowKeys(['id', 'name', 'id']);
    expect(keys).toEqual(['id', 'name', 'id_2']);
    expect(jsonRow(keys, [1, 'a', 2])).toBe('{"id":1,"name":"a","id_2":2}');
  });
});
