import { GrblProtocolParser } from '../src/grbl/protocol.js';

describe('GrblProtocolParser', () => {
  it('parses fragmented and combined messages', () => {
    const parser = new GrblProtocolParser();
    expect(parser.feed(Buffer.from('o'))).toEqual([]);
    expect(parser.feed(Buffer.from('k\r\n<Idle|MPos:0,0,0>\n'))).toEqual([
      { type: 'ok' },
      { type: 'status', state: 'Idle', raw: '<Idle|MPos:0,0,0>' },
    ]);
  });

  it('keeps unknown firmware lines bounded and non-successful', () => {
    const parser = new GrblProtocolParser();
    expect(parser.feed(Buffer.from('vendor diagnostic\n'))).toEqual([
      { type: 'diagnostic', value: 'vendor diagnostic' },
    ]);
  });
});
