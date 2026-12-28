import { StreamTickets } from './stream-tickets';

const GRANT = {
  sessionIdHash: 's1',
  terminalId: 'a'.repeat(32),
  resumeKey: 'k',
};

describe('StreamTickets', () => {
  it('a ticket works once, for the session and terminal it was issued to', () => {
    const tickets = new StreamTickets(30_000, 10);
    const ticket = tickets.issue(GRANT);
    expect(tickets.consume(ticket, 's1', GRANT.terminalId)).toEqual(GRANT);
    expect(tickets.consume(ticket, 's1', GRANT.terminalId)).toBeUndefined();
  });

  it("another session's cookie or another terminal can't use a ticket, and spends it", () => {
    const tickets = new StreamTickets(30_000, 10);
    const ticket = tickets.issue(GRANT);
    expect(tickets.consume(ticket, 's2', GRANT.terminalId)).toBeUndefined();
    expect(tickets.consume(ticket, 's1', GRANT.terminalId)).toBeUndefined();
    const other = tickets.issue(GRANT);
    expect(tickets.consume(other, 's1', 'b'.repeat(32))).toBeUndefined();
  });

  it('a ticket past its time is refused', () => {
    let now = 1_000;
    const tickets = new StreamTickets(30_000, 10, () => now);
    const ticket = tickets.issue(GRANT);
    now += 30_000;
    expect(tickets.consume(ticket, 's1', GRANT.terminalId)).toBeUndefined();
  });

  it('keeps at most max tickets, dropping the oldest', () => {
    const tickets = new StreamTickets(30_000, 2);
    const first = tickets.issue(GRANT);
    tickets.issue(GRANT);
    const third = tickets.issue(GRANT);
    expect(tickets.size).toBe(2);
    expect(tickets.consume(first, 's1', GRANT.terminalId)).toBeUndefined();
    expect(tickets.consume(third, 's1', GRANT.terminalId)).toEqual(GRANT);
  });

  it('an empty ticket is refused', () => {
    expect(new StreamTickets(30_000, 2).consume('', 's1', 'x')).toBeUndefined();
  });
});
