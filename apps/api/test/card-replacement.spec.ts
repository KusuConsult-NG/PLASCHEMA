import { prisma } from '@ace/database';
import { enrolmentIdForms, localPhone, readDates, sameDate, sameName } from '../src/enrolment/identity-match';
import { PlaschemaEnrolmentService } from '../src/enrolment/enrolment.service';
import { AgentToolsService } from '../src/agent-tools/agent-tools.service';

// A lost or damaged ID card is settled on the call: the caller's own details
// are checked against the lodged enrollee register, never read back to them.
describe('identity-match', () => {
  it('reads the date shapes PLASCHEMA exports carry, day before month', () => {
    expect(readDates('1985-03-04')).toEqual([{ y: 1985, m: 3, d: 4 }]);
    expect(readDates('04/03/1985')).toEqual([{ y: 1985, m: 3, d: 4 }]);
    expect(readDates('03/24/1985')).toEqual([{ y: 1985, m: 3, d: 24 }]);
    expect(readDates('4-Mar-1985')).toEqual([{ y: 1985, m: 3, d: 4 }]);
    expect(readDates('4th March, 1985')).toEqual([{ y: 1985, m: 3, d: 4 }]);
    expect(readDates('March 4 1985')).toEqual([{ y: 1985, m: 3, d: 4 }]);
    expect(readDates('31/02/1985')).toEqual([]);
    expect(readDates('')).toEqual([]);
    expect(readDates('not a date')).toEqual([]);
  });

  it('treats two-digit years as past births', () => {
    expect(readDates('04/03/85')[0].y).toBe(1985);
    expect(readDates('04/03/05')[0].y).toBe(2005);
  });

  it('compares a spoken date with a register date', () => {
    expect(sameDate('1985-03-04', '04/03/1985')).toBe(true);
    expect(sameDate('1985-04-03', '04/03/1985')).toBe(false);
    expect(sameDate('1985-03-04', null)).toBe(false);
  });

  it('reads a future birth year on record as the century before (2065 for 1965)', () => {
    expect(sameDate('1965-04-04', '2065-04-04')).toBe(true);
    expect(sameDate('2065-04-04', '2065-04-04')).toBe(true);
    expect(sameDate('1966-04-04', '2065-04-04')).toBe(false);
    expect(sameDate('1965-04-04', '0000-00-00')).toBe(false);
    // A past year on record is never shifted.
    expect(sameDate('1885-03-04', '1985-03-04')).toBe(false);
  });

  it('matches names on two shared words in any order, ignoring titles', () => {
    expect(sameName('Sunday Joy', 'JOY SUNDAY OKON')).toBe(true);
    expect(sameName('Mrs. Joy Okon', 'Okon Joy')).toBe(true);
    expect(sameName('Joy', 'JOY SUNDAY OKON')).toBe(false);
    expect(sameName('Joy Bala', 'JOY SUNDAY OKON')).toBe(false);
    expect(sameName('Danjuma', 'DANJUMA')).toBe(true);
    expect(sameName('', 'DANJUMA')).toBe(false);
  });

  it('turns a spoken enrolment number into the forms the register may hold', () => {
    expect(enrolmentIdForms('PLASCHEMA 2026 00100421')).toContain('PLASCHEMA/2026/00100421');
    expect(enrolmentIdForms('plaschema slash 2026 slash 00100421')).toContain('plaschema/2026/00100421');
    expect(enrolmentIdForms('PLA / 0042')).toContain('PLA/0042');
  });

  it('puts Nigerian numbers in the importer\'s local form', () => {
    expect(localPhone('+2348031234567')).toBe('08031234567');
    expect(localPhone('8031234567')).toBe('08031234567');
    expect(localPhone('0803 123 4567')).toBe('08031234567');
    expect(localPhone('12345')).toBeNull();
  });
});

describe('verifyEnrolleeIdentity', () => {
  const record = { id: 'rec-1', enrollmentId: 'PLA/0042', fullName: 'JOY SUNDAY OKON', dateOfBirth: '04/03/1985' };
  afterEach(() => jest.restoreAllMocks());

  it('reports no register when none is lodged', async () => {
    jest.spyOn(prisma.enrolleeRecord, 'findFirst').mockResolvedValue(null as any);
    const svc = new PlaschemaEnrolmentService();
    await expect(svc.verifyEnrolleeIdentity('org-1', { fullName: 'Joy Okon', dateOfBirth: '1985-03-04', enrolleeId: 'PLA/0042' })).resolves.toEqual({ registry: false });
  });

  it('needs the name AND the date of birth to match a looked-up record', async () => {
    jest.spyOn(prisma.enrolleeRecord, 'findFirst').mockResolvedValue({ id: 'x' } as any);
    const findMany = jest.spyOn(prisma.enrolleeRecord, 'findMany').mockResolvedValue([record] as any);
    const svc = new PlaschemaEnrolmentService();

    await expect(svc.verifyEnrolleeIdentity('org-1', { fullName: 'Joy Okon', dateOfBirth: '1985-03-04', enrolleeId: 'pla/0042', phoneNumber: '+2348031234567' }))
      .resolves.toEqual({ registry: true, verified: true, recordId: 'rec-1', enrolleeId: 'PLA/0042' });
    const where = (findMany.mock.calls[0][0] as any).where;
    expect(where.organizationId).toBe('org-1');
    expect(where.OR).toEqual(expect.arrayContaining([{ phoneNumber: '08031234567' }]));
    expect(where.OR[0].enrollmentId.in).toContain('pla/0042');

    await expect(svc.verifyEnrolleeIdentity('org-1', { fullName: 'Joy Okon', dateOfBirth: '1986-03-04', enrolleeId: 'PLA/0042' }))
      .resolves.toEqual({ registry: true, verified: false });
    await expect(svc.verifyEnrolleeIdentity('org-1', { fullName: 'Bala Musa', dateOfBirth: '1985-03-04', enrolleeId: 'PLA/0042' }))
      .resolves.toEqual({ registry: true, verified: false });
  });

  it('looks nothing up without an identifier', async () => {
    jest.spyOn(prisma.enrolleeRecord, 'findFirst').mockResolvedValue({ id: 'x' } as any);
    const findMany = jest.spyOn(prisma.enrolleeRecord, 'findMany');
    const svc = new PlaschemaEnrolmentService();
    await expect(svc.verifyEnrolleeIdentity('org-1', { fullName: 'Joy Okon', dateOfBirth: '1985-03-04' })).resolves.toEqual({ registry: true, verified: false });
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('requestCardReplacement', () => {
  function build(outcomes: any[]) {
    const verify = jest.fn();
    for (const o of outcomes) verify.mockResolvedValueOnce(o);
    const createTicket = jest.fn().mockResolvedValue({ ticketNumber: 'PLA-000123' });
    const svc = new AgentToolsService({} as any, { createTicket } as any, {} as any, {} as any, {} as any, {} as any, { verifyEnrolleeIdentity: verify } as any);
    (svc as any).contactFor = jest.fn().mockResolvedValue({ id: 'contact-1' });
    return { svc, verify, createTicket };
  }
  const ask = (phoneNumber: string, extra: any = {}) => ({ phoneNumber, fullName: 'Joy Okon', dateOfBirth: '1985-03-04', enrolleeId: 'PLA/0042', ...extra });

  it('asks for the name and date of birth before checking anything', async () => {
    const { svc, verify } = build([]);
    const r = await svc.requestCardReplacement('org-1', { phoneNumber: '+2348030000001', fullName: 'Joy Okon' });
    expect(r.ok).toBe(false);
    expect((r.data as any).instruction).toMatch(/date of birth/);
    expect(verify).not.toHaveBeenCalled();
  });

  it('opens a replacement case on a match, with no NIN or date of birth in it, and sends no one to an office', async () => {
    const { svc, createTicket } = build([{ registry: true, verified: true, recordId: 'rec-1', enrolleeId: 'PLA/0042' }]);
    const r = await svc.requestCardReplacement('org-1', ask('+2348030000002', { nin: '12345678901' }));
    expect(r.ok).toBe(true);
    expect(r.speak).toMatch(/replacement/i);
    expect(r.speak).not.toMatch(/\boffice\b|visit/i);
    const ticket = createTicket.mock.calls[0][1];
    expect(ticket.subject).toBe('Replacement ID card');
    expect(ticket.caseFields.category).toBe('id_card_replacement');
    const text = JSON.stringify(ticket);
    expect(text).not.toContain('12345678901');
    expect(text).not.toContain('1985');
  });

  it('never says which detail was wrong, and stops after two failed tries', async () => {
    const no = { registry: true, verified: false };
    const { svc, verify, createTicket } = build([no, no]);
    const first = await svc.requestCardReplacement('org-1', ask('+2348030000003'));
    expect(first.ok).toBe(false);
    expect(first.speak).toMatch(/do not match our records/);
    expect(first.speak).not.toMatch(/name was|date of birth was|wrong/i);
    const second = await svc.requestCardReplacement('org-1', ask('+2348030000003'));
    expect(second.data).toMatchObject({ locked: true });
    expect(second.speak).toMatch(/call you back/);
    const third = await svc.requestCardReplacement('org-1', ask('+2348030000003'));
    expect(third.data).toMatchObject({ locked: true });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(createTicket).not.toHaveBeenCalled();
  });

  it('offers a callback when no register is lodged', async () => {
    const { svc, createTicket } = build([{ registry: false }]);
    const r = await svc.requestCardReplacement('org-1', ask('+2348030000004'));
    expect(r.ok).toBe(false);
    expect(r.speak).toMatch(/call you back/);
    expect(createTicket).not.toHaveBeenCalled();
  });
});
