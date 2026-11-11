export type GrblEvent =
  | { type: 'ok' }
  | { type: 'error'; code: number }
  | { type: 'alarm'; code: number }
  | { type: 'status'; state: string; raw: string }
  | { type: 'startup'; firmware: string }
  | { type: 'diagnostic'; value: string };

export class GrblProtocolParser {
  private buffer = '';

  feed(bytes: Uint8Array): GrblEvent[] {
    const chunk = Buffer.from(bytes).toString('ascii');
    if (!Buffer.from(chunk, 'ascii').equals(Buffer.from(bytes))) {
      throw new Error('GRBL_NON_ASCII_RESPONSE');
    }
    this.buffer += chunk.replace(/\r/g, '');
    if (this.buffer.length > 4_096) throw new Error('GRBL_RESPONSE_LIMIT');
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    return lines.filter(Boolean).map((line) => this.parseLine(line));
  }

  private parseLine(line: string): GrblEvent {
    if (line === 'ok') return { type: 'ok' };
    const error = /^error:(\d{1,3})$/.exec(line);
    if (error?.[1]) return { type: 'error', code: Number(error[1]) };
    const alarm = /^ALARM:(\d{1,3})$/.exec(line);
    if (alarm?.[1]) return { type: 'alarm', code: Number(alarm[1]) };
    const status = /^<([A-Za-z]+)(?:\|[^<>]*)?>$/.exec(line);
    if (status?.[1]) return { type: 'status', state: status[1], raw: line };
    if (/^Grbl \d+\.\d+[A-Za-z]?/.test(line)) {
      return { type: 'startup', firmware: line.slice(0, 64) };
    }
    return { type: 'diagnostic', value: line.slice(0, 160) };
  }
}
