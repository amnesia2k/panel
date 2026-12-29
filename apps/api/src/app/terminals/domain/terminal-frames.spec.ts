import { attachedFrame, parseControlFrame } from './terminal-frames';

describe('parseControlFrame', () => {
  it('reads a resize', () => {
    expect(parseControlFrame('{"type":"resize","cols":120,"rows":40}')).toEqual(
      {
        type: 'resize',
        cols: 120,
        rows: 40,
      },
    );
  });

  it.each([
    ['not JSON', 'resize'],
    ['an array', '[1,2]'],
    ['another type', '{"type":"input","cols":1,"rows":1}'],
    ['an extra field', '{"type":"resize","cols":80,"rows":24,"x":1}'],
    ['a missing field', '{"type":"resize","cols":80}'],
    ['a fraction', '{"type":"resize","cols":80.5,"rows":24}'],
    ['too many columns', '{"type":"resize","cols":1001,"rows":24}'],
    ['no rows', '{"type":"resize","cols":80,"rows":0}'],
    ['a string size', '{"type":"resize","cols":"80","rows":24}'],
  ])('refuses %s', (_name, text) => {
    expect(parseControlFrame(text)).toBeUndefined();
  });
});

describe('attachedFrame', () => {
  it('names the terminal and how much replay follows', () => {
    const terminal = { id: 'a'.repeat(32) } as Parameters<
      typeof attachedFrame
    >[0];
    expect(JSON.parse(attachedFrame(terminal, 42))).toEqual({
      type: 'attached',
      terminal,
      replayBytes: 42,
    });
  });
});
