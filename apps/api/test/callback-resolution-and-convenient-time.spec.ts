jest.mock('@ace/database', () => {
  const actual = jest.requireActual('@ace/database');
  return {
    ...actual,
    outboundContactHoursFrom: jest.fn(),
    newReference: jest.fn(),
    withCitizenCallbackLock: jest.fn(),
    recordAgencyAudit: jest.fn(),
  };
});

import * as db from '@ace/database';
import { callbackOpening } from '../src/telephony/callback-opening';
import {
  parseConvenientCallbackTime,
  parseNaturalPreferredTime,
  resolvedCaseSubject,
  scheduleResolutionCallback,
} from '../src/telephony/callback-scheduling';
import { askedMinutes, AgentToolsService } from '../src/agent-tools/agent-tools.service';
import { CasesService } from '../src/cases/cases.service';
import { CrmService } from '../src/crm/crm.service';
import { CallbacksController } from '../src/telephony/callbacks.controller';

const mockOutboundHours = db.outboundContactHoursFrom as jest.Mock;
const mockNewReference = db.newReference as jest.Mock;
const mockCallbackLock = db.withCitizenCallbackLock as jest.Mock;
const mockRecordAudit = db.recordAgencyAudit as jest.Mock;

describe('Callback scheduling — convenient times & automatic resolution callbacks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOutboundHours.mockResolvedValue({
      openHour: 8,
      closeHour: 18,
      days: [1, 2, 3, 4, 5],
    });
    mockRecordAudit.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('parseNaturalPreferredTime (Africa/Lagos, UTC+1)', () => {
    // Wednesday 2026-12-09 10:00 WAT = 2026-12-09T09:00:00.000Z
    const now = new Date('2026-12-09T09:00:00.000Z');

    it('parses "tomorrow at 10am" in WAT', () => {
      const target = parseNaturalPreferredTime('tomorrow at 10am', now);
      expect(target?.toISOString()).toBe('2026-12-10T09:00:00.000Z');
    });

    it('parses "today at 3:30pm" in WAT', () => {
      const target = parseNaturalPreferredTime('today at 3:30pm', now);
      expect(target?.toISOString()).toBe('2026-12-09T14:30:00.000Z');
    });

    it('rolls a bare past clock time ("after 9am") to tomorrow', () => {
      const target = parseNaturalPreferredTime('after 9am', now);
      expect(target?.toISOString()).toBe('2026-12-10T08:00:00.000Z');
    });

    it('parses relative phrases like "in 2 hours"', () => {
      const target = parseNaturalPreferredTime('in 2 hours', now);
      expect(target?.toISOString()).toBe('2026-12-09T11:00:00.000Z');
    });

    it('parses weekday + time like "Friday at 11am"', () => {
      const target = parseNaturalPreferredTime('Friday at 11am', now);
      // 2026-12-11 is Friday; 11:00 WAT = 10:00 UTC
      expect(target?.toISOString()).toBe('2026-12-11T10:00:00.000Z');
    });

    it('returns null when no recognisable time is present', () => {
      expect(parseNaturalPreferredTime('whenever an officer is free', now)).toBeNull();
    });
  });

  describe('parseConvenientCallbackTime', () => {
    const now = new Date('2026-12-09T09:00:00.000Z');

    it('prefers an explicit valid future ISO scheduledFor timestamp', () => {
      const res = parseConvenientCallbackTime({
        scheduledFor: '2026-12-10T14:00:00+01:00',
        preferredTime: 'tomorrow at 2pm',
        whenMinutes: 60,
        now,
      });
      expect(res.targetTime.toISOString()).toBe('2026-12-10T13:00:00.000Z');
      expect(res.preferredTime).toBe('tomorrow at 2pm');
      expect(res.promisedText).toBe('tomorrow at 2pm');
    });

    it('falls back to natural preferredTime when scheduledFor is absent', () => {
      const res = parseConvenientCallbackTime({
        preferredTime: 'tomorrow at 10am',
        now,
      });
      expect(res.targetTime.toISOString()).toBe('2026-12-10T09:00:00.000Z');
      expect(res.preferredTime).toBe('tomorrow at 10am');
      expect(res.promisedText).toBe('tomorrow at 10am');
    });

    it('preserves exact legacy promisedText labels when only whenMinutes is passed', () => {
      expect(parseConvenientCallbackTime({ whenMinutes: 60, now }).promisedText).toBe('Within the hour');
      expect(parseConvenientCallbackTime({ whenMinutes: 240, now }).promisedText).toBe('Later today');
      expect(parseConvenientCallbackTime({ whenMinutes: 1440, now }).promisedText).toBe('Tomorrow');
      expect(parseConvenientCallbackTime({ whenMinutes: 4320, now }).promisedText).toBe('In 3 days');
    });
  });

  describe('scheduleResolutionCallback', () => {
    const now = new Date('2026-12-09T09:00:00.000Z'); // Wed 10:00 WAT (inside business hours)

    function stubCallbackDb(opts: {
      contact: { id: string; phoneNumber: string; metadata?: any } | null;
      existingCallback?: any;
    }) {
      jest.spyOn(db.prisma.contact, 'findFirst').mockResolvedValue(opts.contact as any);
      mockNewReference.mockResolvedValue('48291');

      const createMock = jest.fn().mockImplementation(async ({ data }) => ({
        id: 'cb-new-1',
        ...data,
      }));
      const updateMock = jest.fn().mockImplementation(async ({ where, data }) => ({
        id: where.id,
        reference: opts.existingCallback?.reference ?? '48291',
        phoneNumber: opts.contact?.phoneNumber ?? '+2348031234567',
        ...opts.existingCallback,
        ...data,
      }));

      mockCallbackLock.mockImplementation(async (_p, _org, _cid, fn: any) =>
        fn({
          callbackRequest: {
            findFirst: jest.fn().mockResolvedValue(opts.existingCallback ?? null),
            create: createMock,
            update: updateMock,
          },
        }),
      );

      return { createMock, updateMock };
    }

    it('schedules a DUE resolution callback when a case is resolved during service hours', async () => {
      const { createMock } = stubCallbackDb({
        contact: { id: 'c-1', phoneNumber: '+2348031234567', metadata: {} },
      });

      const res = await scheduleResolutionCallback({
        organizationId: 'org-1',
        ticketId: 't-1',
        ticketNumber: '55123',
        subject: 'Refused covered malaria drugs at Bukuru clinic',
        contactId: 'c-1',
        resolutionOutcome: 'Facility reimbursed the enrollee and confirmed stock.',
        now,
      });

      expect(createMock).toHaveBeenCalledTimes(1);
      expect(res).toMatchObject({
        id: 'cb-new-1',
        reference: '48291',
        status: 'DUE',
        preferredTime: null,
      });
      const createdData = createMock.mock.calls[0][0].data;
      expect(createdData.reason).toContain('Case 55123 resolved');
      expect(createdData.reason).toContain('reimbursed');
      // The call opens with the news. Without it they would hear that the information is not available yet.
      expect(createdData.updateNote).toBe('Your case has been resolved. Facility reimbursed the enrollee and confirmed stock.');
    });

    it('honours the enrollee saved preferredCallbackTime from contact metadata', async () => {
      const { createMock } = stubCallbackDb({
        contact: {
          id: 'c-2',
          phoneNumber: '+2348031234567',
          metadata: { preferredCallbackTime: 'tomorrow at 10am' },
        },
      });

      const res = await scheduleResolutionCallback({
        organizationId: 'org-1',
        ticketId: 't-2',
        ticketNumber: '55124',
        subject: 'ID card replacement',
        contactId: 'c-2',
        resolutionOutcome: 'New PLASCHEMA ID card is ready for pickup.',
        now,
      });

      expect(res).toMatchObject({
        status: 'PENDING',
        preferredTime: 'tomorrow at 10am',
        dueAt: '2026-12-10T09:00:00.000Z',
      });
      expect(createMock.mock.calls[0][0].data.preferredTime).toBe('tomorrow at 10am');
    });

    it('never tells the enrollee what staff wrote for each other', async () => {
      const { createMock } = stubCallbackDb({ contact: { id: 'c-1', phoneNumber: '+2348031234567', metadata: {} } });
      await scheduleResolutionCallback({
        organizationId: 'org-1',
        ticketId: 't-1',
        ticketNumber: '55123',
        subject: 'Card not received',
        contactId: 'c-1',
        note: 'Caller was rude, handled by Jos office.',
        now,
      });
      expect(createMock.mock.calls[0][0].data.updateNote).toBe('Your case has been resolved.');
    });

    it('is said as what the case was about, then the news', () => {
      const reason = 'Case 55123 resolved — Card not received: The new card is at the Jos office — staff note';
      const said = callbackOpening({ greeting: 'Good morning', citizenName: null, agencyName: 'PLASCHEMA', reference: '48291', reason, about: resolvedCaseSubject(reason), update: 'Your case has been resolved. The new card is at the Jos office.' });
      expect(said).toContain('concerning Card not received. Here is the update: Your case has been resolved.');
      expect(said).not.toMatch(/staff note|55123/);
      expect(resolvedCaseSubject('How do I renew?')).toBeNull();
    });

    it('keeps what they were already waiting to hear about, and starts the tries again', async () => {
      const { updateMock } = stubCallbackDb({
        contact: { id: 'c-3', phoneNumber: '+2348031234567', metadata: {} },
        existingCallback: { id: 'cb-existing', reference: '11223', status: 'PENDING', reason: 'How do I add my newborn?', attempts: 2 },
      });
      await scheduleResolutionCallback({ organizationId: 'org-1', ticketId: 't-3', ticketNumber: '55125', subject: 'Card not received', contactId: 'c-3', now });
      const data = updateMock.mock.calls[0][0].data;
      expect(data.reason).toMatch(/^Case 55125 resolved — Card not received\nAlso asked: How do I add my newborn\?$/);
      expect(data).toMatchObject({ attempts: 0, networkFailures: 0 });
    });

    it('updates an existing open callback instead of duplicating it', async () => {
      const { createMock, updateMock } = stubCallbackDb({
        contact: { id: 'c-3', phoneNumber: '+2348031234567', metadata: {} },
        existingCallback: {
          id: 'cb-existing',
          reference: '11223',
          status: 'PENDING',
          preferredTime: 'after 3pm',
        },
      });

      const res = await scheduleResolutionCallback({
        organizationId: 'org-1',
        ticketId: 't-3',
        ticketNumber: '55125',
        subject: 'Enrolment activation',
        contactId: 'c-3',
        resolutionOutcome: 'Enrolment is now active.',
        preferredTime: 'today at 4pm',
        now,
      });

      expect(createMock).not.toHaveBeenCalled();
      expect(updateMock).toHaveBeenCalledTimes(1);
      expect(res).toMatchObject({
        id: 'cb-existing',
        reference: '11223',
        preferredTime: 'today at 4pm',
      });
    });

    it('skips anonymous reports and contacts without a valid dialable phone number', async () => {
      const findSpy = jest.spyOn(db.prisma.contact, 'findFirst');
      const anonRes = await scheduleResolutionCallback({
        organizationId: 'org-1',
        ticketId: 't-anon',
        ticketNumber: '55126',
        subject: 'Anonymous complaint',
        contactId: 'c-anon',
        isAnonymous: true,
        resolutionOutcome: 'Resolved.',
        now,
      });
      expect(anonRes).toBeNull();
      expect(findSpy).not.toHaveBeenCalled();

      findSpy.mockResolvedValue({ id: 'c-no-phone', phoneNumber: 'anonymous', metadata: {} } as any);
      const noPhoneRes = await scheduleResolutionCallback({
        organizationId: 'org-1',
        ticketId: 't-nophone',
        ticketNumber: '55127',
        subject: 'Withheld caller',
        contactId: 'c-no-phone',
        resolutionOutcome: 'Resolved.',
        now,
      });
      expect(noPhoneRes).toBeNull();
    });
  });

  describe('AgentToolsService.requestCallback convenient-time booking & rescheduling', () => {
    it('books a callback at the caller convenient preferredTime and saves it on contact metadata', async () => {
      const svc = new AgentToolsService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      jest.spyOn(svc as any, 'contactFor').mockResolvedValue({
        id: 'c-agent-1',
        phoneNumber: '+2348039990001',
        metadata: { lga: 'Jos South' },
      });
      const contactUpdateMock = jest
        .spyOn(db.prisma.contact, 'update')
        .mockResolvedValue({ id: 'c-agent-1' } as any);
      mockNewReference.mockResolvedValue('71234');

      const createMock = jest.fn().mockImplementation(async ({ data }) => ({
        id: 'cb-agent-1',
        ...data,
      }));
      mockCallbackLock.mockImplementation(async (_p, _org, _cid, fn: any) =>
        fn({
          callbackRequest: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: createMock,
            update: jest.fn(),
          },
        }),
      );

      const res = await svc.requestCallback('org-1', {
        phoneNumber: '+2348039990001',
        reason: 'Follow up on enrolment status check',
        preferredTime: 'tomorrow at 10am',
        numberConfirmed: true,
      });

      expect(res.ok).toBe(true);
      expect(res.data?.preferredTime).toBe('tomorrow at 10am');
      expect(res.speak).toContain('tomorrow at 10am');
      expect(createMock.mock.calls[0][0].data.preferredTime).toBe('tomorrow at 10am');
      expect(contactUpdateMock).toHaveBeenCalledWith({
        where: { id: 'c-agent-1' },
        data: { metadata: { lga: 'Jos South', preferredCallbackTime: 'tomorrow at 10am' } },
      });
    });

    it('reschedules an existing open callback using preferredTime without requiring whenMinutes', async () => {
      const svc = new AgentToolsService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
      jest.spyOn(svc as any, 'contactFor').mockResolvedValue({
        id: 'c-agent-2',
        phoneNumber: '+2348039990002',
        metadata: {},
      });
      jest.spyOn(db.prisma.contact, 'update').mockResolvedValue({ id: 'c-agent-2' } as any);

      const updateMock = jest.fn().mockImplementation(async ({ where, data }) => ({
        id: where.id,
        reference: '71235',
        ...data,
      }));
      mockCallbackLock.mockImplementation(async (_p, _org, _cid, fn: any) =>
        fn({
          callbackRequest: {
            findFirst: jest.fn().mockResolvedValue({
              id: 'cb-existing-2',
              reference: '71235',
              phoneNumber: '+2348039990002',
              promisedText: 'Tomorrow',
              reason: 'enrolment status check',
              preferredTime: 'tomorrow morning',
            }),
            create: jest.fn(),
            update: updateMock,
          },
        }),
      );

      const res = await svc.requestCallback('org-1', {
        phoneNumber: '+2348039990002',
        reason: 'Follow up on enrolment status check',
        preferredTime: 'Friday at 2pm',
        reschedule: true,
        numberConfirmed: true,
      });

      expect(res.ok).toBe(true);
      expect(res.data?.rescheduled).toBe(true);
      expect(res.data?.preferredTime).toBe('Friday at 2pm');
      expect(updateMock).toHaveBeenCalledTimes(1);
      expect(updateMock.mock.calls[0][0].data.preferredTime).toBe('Friday at 2pm');
    });
  });

  describe('CasesService.moveStage & CrmService.updateTicketStatus resolution hooks', () => {
    it('schedules a resolution callback when CasesService moves a case to RESOLVED', async () => {
      const cases = new CasesService();
      const user = { userId: 'u-1', organizationId: 'org-1', role: 'AGENT', email: 'a@test' } as any;
      const actor = { userId: 'u-1', email: 'a@test', role: 'AGENT' } as any;

      jest.spyOn(db.prisma.ticket, 'findFirst').mockResolvedValue({
        id: 'case-1',
        organizationId: 'org-1',
        ticketNumber: '61001',
        subject: 'Out-of-stock essential drugs',
        contactId: 'c-10',
        isAnonymous: false,
        caseStage: 'ACTION_IN_PROGRESS',
        resolutionOutcome: null,
      } as any);
      jest.spyOn(db.prisma.ticket, 'update').mockResolvedValue({
        id: 'case-1',
        ticketNumber: '61001',
        caseStage: 'RESOLVED',
        status: 'RESOLVED',
      } as any);
      jest.spyOn(db.prisma.contact, 'findFirst').mockResolvedValue({
        id: 'c-10',
        phoneNumber: '+2348031112222',
        metadata: {},
      } as any);
      mockNewReference.mockResolvedValue('88111');
      mockCallbackLock.mockImplementation(async (_p, _org, _cid, fn: any) =>
        fn({
          callbackRequest: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'cb-case-1', ...data })),
            update: jest.fn(),
          },
        }),
      );

      const res: any = await cases.moveStage(
        user,
        actor,
        'case-1',
        'RESOLVED',
        'Drugs restocked and dispensed to enrollee.',
        'Confirmed by facility pharmacist.',
        'tomorrow at 10am',
      );

      expect(res.caseStage).toBe('RESOLVED');
      expect(res.resolutionCallback).toMatchObject({
        id: 'cb-case-1',
        reference: '88111',
        preferredTime: 'tomorrow at 10am',
      });
    });

    it('schedules a resolution callback when CrmService resolves a ticket (and honours scheduleCallback=false)', async () => {
      const crm = new CrmService({} as any, {} as any);
      const user = { userId: 'u-1', organizationId: 'org-1', role: 'ADMIN' } as any;
      const actor = { userId: 'u-1', email: 'a@test', role: 'AGENT' } as any;

      jest.spyOn(db.prisma.ticket, 'findFirst').mockResolvedValue({
        id: 'tck-1',
        organizationId: 'org-1',
        ticketNumber: '61002',
        subject: 'Primary facility transfer request',
        contactId: 'c-11',
        isAnonymous: false,
        status: 'OPEN',
        resolvedAt: null,
        resolutionOutcome: null,
      } as any);
      jest.spyOn(db.prisma.ticket, 'update').mockResolvedValue({
        id: 'tck-1',
        ticketNumber: '61002',
        status: 'RESOLVED',
      } as any);
      jest.spyOn(db.prisma.contact, 'findFirst').mockResolvedValue({
        id: 'c-11',
        phoneNumber: '+2348031113333',
        metadata: { preferredCallbackTime: 'after 4pm' },
      } as any);
      mockNewReference.mockResolvedValue('88112');
      mockCallbackLock.mockImplementation(async (_p, _org, _cid, fn: any) =>
        fn({
          callbackRequest: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'cb-crm-1', ...data })),
            update: jest.fn(),
          },
        }),
      );

      const resolved: any = await crm.updateTicketStatus('tck-1', 'RESOLVED' as any, user, actor, {
        resolutionNote: 'Facility transfer approved.',
      });
      expect(resolved.resolutionCallback).toMatchObject({
        id: 'cb-crm-1',
        reference: '88112',
        preferredTime: 'after 4pm',
      });

      mockCallbackLock.mockClear();
      const optedOut: any = await crm.updateTicketStatus('tck-1', 'RESOLVED' as any, user, actor, {
        resolutionNote: 'Facility transfer approved.',
        scheduleCallback: false,
      });
      expect(optedOut.resolutionCallback).toBeUndefined();
      expect(mockCallbackLock).not.toHaveBeenCalled();
      // Not closed, and nobody rung, without saying what was done.
      await expect(crm.updateTicketStatus('tck-1', 'RESOLVED' as any, user, actor)).rejects.toThrow(/Record what was actually done/);
      expect(mockCallbackLock).not.toHaveBeenCalled();
    });
  });

  describe('when the caller asked to be rung', () => {
    const now = new Date('2026-12-23T09:00:00Z'); // Wednesday, 10:00 in Jos
    it.each([
      ['their own clock time, not the sum', 'tomorrow at 10am', undefined, 60, 1440],
      ['the sum, for words with no clock time', 'tomorrow after four in the afternoon', undefined, 1830, 1830],
      ['the sum, for next week', 'next Friday at 10am', undefined, 12960, 12960],
      ['their words, when there is no sum', 'tomorrow morning', undefined, undefined, 1380],
      ['an exact time given', 'then', '2026-12-23T11:00:00Z', undefined, 120],
      ['nothing', 'any time', undefined, undefined, undefined],
      ['nothing for a time gone by', '', '2026-12-22T11:00:00Z', undefined, undefined],
    ])('%s: %j', (_, words, at, sum, minutes) => {
      expect(askedMinutes(words, at, sum, now)).toBe(minutes);
    });
  });

  describe('CallbacksController.reschedule', () => {
    it('reschedules an open callback from a natural preferredTime phrase without dueAt', async () => {
      const ctrl = new CallbacksController({} as any);
      const updateManyMock = jest
        .spyOn(db.prisma.callbackRequest, 'updateMany')
        .mockResolvedValue({ count: 1 } as any);
      jest
        .spyOn(db.prisma.callbackRequest, 'findUnique')
        .mockResolvedValue({ id: 'cb-99', reference: '90123' } as any);

      const res = await ctrl.reschedule(
        { user: { organizationId: 'org-1', userId: 'u-1', role: 'AGENT' } as any },
        'cb-99',
        { preferredTime: 'tomorrow at 10am' },
      );

      expect(res.ok).toBe(true);
      expect(res.reference).toBe('90123');
      expect(res.preferredTime).toBe('tomorrow at 10am');
      expect(Date.parse(res.dueAt)).toBeGreaterThan(Date.now());
      expect(updateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'cb-99', organizationId: 'org-1' }),
          data: expect.objectContaining({
            status: 'PENDING',
            preferredTime: 'tomorrow at 10am',
          }),
        }),
      );
      // The words of the promise decide whether the assistant may ring by itself, so a new time leaves them alone.
      expect((updateManyMock.mock.calls[0][0] as any).data).not.toHaveProperty('promisedText');
    });

    it('rejects unrecognisable preferredTime when dueAt is omitted', async () => {
      const ctrl = new CallbacksController({} as any);
      await expect(
        ctrl.reschedule(
          { user: { organizationId: 'org-1', userId: 'u-1', role: 'AGENT' } as any },
          'cb-99',
          { preferredTime: 'whenever you feel like it' },
        ),
      ).rejects.toThrow(/Could not understand preferredTime/i);
    });
  });
});
