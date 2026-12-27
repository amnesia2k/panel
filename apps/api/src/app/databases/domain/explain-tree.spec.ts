import { jsonPlanToTree, pgPlanToTree, sqlitePlanToTree } from './explain-tree';

describe('explain trees', () => {
  it('reads a PostgreSQL plan', () => {
    const tree = pgPlanToTree([
      {
        Plan: {
          'Node Type': 'Hash Join',
          'Total Cost': 10.5,
          Plans: [
            { 'Node Type': 'Seq Scan', 'Relation Name': 'orders' },
            {
              'Node Type': 'Hash',
              Plans: [
                { 'Node Type': 'Index Scan', 'Index Name': 'users_pkey' },
              ],
            },
          ],
        },
      },
    ]);
    expect(tree[0]?.label).toBe('Hash Join');
    expect(tree[0]?.detail).toBe('Total Cost: 10.5');
    expect(tree[0]?.children.map((c) => c.label)).toEqual(['Seq Scan', 'Hash']);
    expect(tree[0]?.children[1]?.children[0]?.detail).toBe(
      'Index Name: users_pkey',
    );
  });

  it('reads any nested JSON plan', () => {
    const tree = jsonPlanToTree({
      query_block: {
        select_id: 1,
        table: { table_name: 't', access_type: 'ALL' },
      },
    });
    expect(tree[0]?.children[0]?.label).toBe('query_block');
    expect(tree[0]?.children[0]?.children[0]).toEqual({
      label: 'table',
      detail: 'table_name: t · access_type: ALL',
      children: [],
    });
  });

  it('nests SQLite plan rows by parent', () => {
    const tree = sqlitePlanToTree([
      { id: 2, parent: 0, detail: 'SCAN a' },
      { id: 3, parent: 0, detail: 'SEARCH b USING INDEX b_x' },
      { id: 5, parent: 3, detail: 'inner' },
    ]);
    expect(tree.map((n) => n.label)).toEqual([
      'SCAN a',
      'SEARCH b USING INDEX b_x',
    ]);
    expect(tree[1]?.children[0]?.label).toBe('inner');
  });
});
