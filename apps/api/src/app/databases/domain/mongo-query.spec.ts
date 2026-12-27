import {
  commonFields,
  decodeCursor,
  encodeCursor,
  findWritingStage,
  MongoQueryError,
  redactJson,
  requireObject,
  requirePipeline,
} from './mongo-query';

describe('findWritingStage', () => {
  it('finds $out and $merge, also inside sub-pipelines', () => {
    expect(findWritingStage([{ $match: {} }, { $out: 'copy' }])).toBe('$out');
    expect(findWritingStage([{ $merge: { into: 'x' } }])).toBe('$merge');
    expect(findWritingStage([{ $facet: { a: [{ $out: 'x' }] } }])).toBe('$out');
    expect(
      findWritingStage([
        { $lookup: { from: 'y', pipeline: [{ $merge: 'z' }], as: 'j' } },
      ]),
    ).toBe('$merge');
    expect(
      findWritingStage([
        { $unionWith: { coll: 'y', pipeline: [{ $out: 'z' }] } },
      ]),
    ).toBe('$out');
    expect(findWritingStage([{ $match: { $out: 1 } }])).toBeNull();
    expect(findWritingStage([{ $group: { _id: '$a' } }])).toBeNull();
  });
});

describe('shapes', () => {
  it('wants objects and pipelines', () => {
    expect(requireObject({ a: 1 }, 'filter')).toEqual({ a: 1 });
    expect(() => requireObject([1], 'filter')).toThrow(MongoQueryError);
    expect(requirePipeline([{ $match: {} }])).toHaveLength(1);
    expect(() => requirePipeline({ $match: {} })).toThrow(MongoQueryError);
  });
});

describe('cursors', () => {
  it('round-trip', () => {
    const id = '{"$oid":"64b7f0c2a1b2c3d4e5f60718"}';
    expect(decodeCursor(encodeCursor({ kind: 'after-id', id }))).toEqual({
      kind: 'after-id',
      id,
    });
    expect(decodeCursor(encodeCursor({ kind: 'skip', skip: 200 }))).toEqual({
      kind: 'skip',
      skip: 200,
    });
    expect(decodeCursor('')).toBeNull();
    expect(() => decodeCursor('nonsense')).toThrow(MongoQueryError);
  });
});

describe('redactJson', () => {
  it('keeps field names and operators, drops every value', () => {
    expect(
      redactJson(
        '{"email": "ada@example.com", "age": {"$gt": 30}, "tags": ["a"], "x": null}',
      ),
    ).toBe('{"email":"?","age":{"$gt":"?"},"tags":["?"],"x":null}');
    expect(redactJson('[{"$match": {"name": "Ada"}}]')).toBe(
      '[{"$match":{"name":"?"}}]',
    );
    expect(redactJson('not json')).toBe('(not valid JSON)');
  });
});

describe('commonFields', () => {
  it('lists _id first, then the most common fields', () => {
    expect(
      commonFields([
        { _id: 1, b: 1, a: 1 },
        { _id: 2, a: 2 },
        { c: 3, a: 3 },
      ]),
    ).toEqual(['_id', 'a', 'b', 'c']);
  });
});
