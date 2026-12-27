import { describe, expect, it } from 'bun:test';
import request from 'supertest';

import type { Borrower, Case, IntakeDecision } from '../src/generated/prisma/client';
import type { Mailer, OutgoingEmail } from '../src/mail/mailer';
import { emailChangeLocked } from '../src/modules/email-change/email-change.errors';
import type {
  ApprovedIntake,
  EmailChangeRepository,
  EmailChangeRow,
  NewEmailChange,
} from '../src/modules/email-change/email-change.repository';
import type { IntakeRepository, IntakeRow } from '../src/modules/intake/intake.repository';
import {
  InMemoryDocumentRepository,
  InMemoryExtractRepository,
  borrowerAuth,
  brokerAuth,
  createTestApp,
} from './helpers/test-app';

const BORROWER_ID = 'test-borrower';
const LOGIN_EMAIL = 'gurvir@example.com';
const NEW_EMAIL = 'new@example.com';
const INTAKE_ID = '01a2a112-4988-7304-8cb8-0d730f93a475';
const CASE_ID = '01a2a112-4988-7304-8cb8-0d730f93a479';
const MISSING_ID = '01a2a112-4988-7304-8cb8-0d730f93a478';

function newBorrower() {
  return {
    borrowerId: BORROWER_ID,
    username: 'gurvir',
    firstName: 'Gurvir',
    lastName: 'Singh',
    email: LOGIN_EMAIL,
    notificationEmail: null,
    phone: '+16045550100',
    passwordHash: 'secret-hash',
    createdAt: new Date(),
  } as Borrower;
}

function approvedIntake(borrower: Borrower, status: Case['status']) {
  return {
    intakeId: INTAKE_ID,
    borrowerId: borrower.borrowerId,
    decision: 'APPROVED',
    caseId: CASE_ID,
    transactionType: 'purchase',
    propertyCity: 'Burnaby',
    propertyProvince: 'BC',
    borrower,
    case: { caseId: CASE_ID, caseName: 'Gurvir Singh - Burnaby', status },
    consentEmailCount: 0,
  } as unknown as IntakeRow;
}

// One borrower object is shared by every row, so an accept shows in the emails sent after it.
class InMemoryEmailChangeRepository implements EmailChangeRepository {
  rows: EmailChangeRow[] = [];
  private borrower: Borrower;
  private intakes: ApprovedIntake[];
  private documents: InMemoryDocumentRepository;

  constructor(
    borrower: Borrower,
    intakes: ApprovedIntake[],
    documents: InMemoryDocumentRepository,
  ) {
    this.borrower = borrower;
    this.intakes = intakes;
    this.documents = documents;
  }

  async findBorrower(borrowerId: string) {
    return borrowerId === this.borrower.borrowerId ? this.borrower : null;
  }

  async create(data: NewEmailChange) {
    const pending = this.rows.find((row) => row.decision === 'PENDING');
    if (pending && pending.newEmail === data.newEmail) return { request: pending, created: false };

    this.rows = this.rows.filter((row) => row.decision !== 'PENDING');
    const request: EmailChangeRow = {
      emailChangeId: Bun.randomUUIDv7(),
      borrowerId: data.borrowerId,
      oldEmail: data.oldEmail,
      newEmail: data.newEmail,
      decision: 'PENDING',
      decidedAt: null,
      createdAt: new Date(),
      borrower: this.borrower,
    };
    this.rows.unshift(request);
    await this.documents.createNotification(null, 'EMAIL_CHANGE_REQUESTED', data.message);
    return { request, created: true };
  }

  async list(decision?: IntakeDecision) {
    return this.rows.filter((row) => !decision || row.decision === decision);
  }

  async find(emailChangeId: string) {
    return this.rows.find((row) => row.emailChangeId === emailChangeId) ?? null;
  }

  async accept(emailChangeId: string) {
    const row = await this.decide(emailChangeId, 'APPROVED');
    this.borrower.notificationEmail = row.newEmail;
    return row;
  }

  reject(emailChangeId: string) {
    return this.decide(emailChangeId, 'REJECTED');
  }

  async listApprovedIntakes() {
    return this.intakes;
  }

  private async decide(emailChangeId: string, decision: IntakeDecision) {
    const row = await this.find(emailChangeId);
    if (!row || row.decision !== 'PENDING') throw emailChangeLocked();
    row.decision = decision;
    row.decidedAt = new Date();
    return row;
  }
}

function intakeRepository(rows: IntakeRow[]): IntakeRepository {
  const notUsed = async () => {
    throw new Error('not used');
  };
  return {
    find: async (intakeId) => rows.find((row) => row.intakeId === intakeId) ?? null,
    recordConsentEmail: async (intakeId, sentTo, sentAt) => {
      const row = rows.find((item) => item.intakeId === intakeId);
      if (!row) throw new Error('no such intake');
      row.consentEmailedAt = sentAt;
      row.consentEmailedTo = sentTo;
      row.consentEmailCount += 1;
      return row;
    },
    list: notUsed,
    reject: notUsed,
    approve: notUsed,
  };
}

class FakeMailer implements Mailer {
  sent: OutgoingEmail[] = [];
  fail: Error | null = null;

  async send(email: OutgoingEmail) {
    if (this.fail) throw this.fail;
    this.sent.push(email);
    return { id: 'email-' + this.sent.length };
  }
}

// caseStatus null = the borrower has no approved request.
function setup(options: { caseStatus?: Case['status'] | null; email?: boolean } = {}) {
  const borrower = newBorrower();
  const intakes: IntakeRow[] = [];
  const caseStatus = options.caseStatus === undefined ? 'OPEN' : options.caseStatus;
  if (caseStatus) intakes.push(approvedIntake(borrower, caseStatus));

  const documents = new InMemoryDocumentRepository(new InMemoryExtractRepository());
  const emailChange = new InMemoryEmailChangeRepository(borrower, intakes, documents);
  const mailer = new FakeMailer();
  const app = createTestApp({
    documents,
    emailChange,
    intake: intakeRepository(intakes),
    mailer: options.email === false ? undefined : mailer,
  });
  return { app, borrower, intakes, emailChange, mailer };
}

type Context = ReturnType<typeof setup>;

function ask(context: Context, newEmail: string) {
  return request(context.app)
    .post('/api/v1/borrower/email-changes')
    .set('Authorization', borrowerAuth())
    .send({ newEmail });
}

function decide(context: Context, emailChangeId: string, action: 'accept' | 'reject') {
  return request(context.app)
    .post(`/api/v1/email-changes/${emailChangeId}/${action}`)
    .set('Authorization', brokerAuth());
}

function listChanges(context: Context, query = '') {
  return request(context.app)
    .get('/api/v1/email-changes' + query)
    .set('Authorization', brokerAuth());
}

function notifications(context: Context) {
  return request(context.app).get('/api/v1/notifications').set('Authorization', brokerAuth());
}

describe('asking for an email change', () => {
  it('makes a pending request and tells the broker, changing nothing yet', async () => {
    const context = setup();
    const response = await ask(context, '  New@Example.com ');

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      emailChangeId: context.emailChange.rows[0].emailChangeId,
      oldEmail: LOGIN_EMAIL,
      newEmail: NEW_EMAIL,
      decision: 'PENDING',
      created: true,
    });
    expect(context.borrower.notificationEmail).toBeNull();
    expect(context.mailer.sent).toHaveLength(0);

    const bell = await notifications(context);
    expect(bell.body.items).toHaveLength(1);
    expect(bell.body.items[0]).toMatchObject({
      caseId: null,
      caseName: null,
      kind: 'EMAIL_CHANGE_REQUESTED',
      message: `Gurvir Singh asked to change their notification email from ${LOGIN_EMAIL} to ${NEW_EMAIL}.`,
    });

    const list = await listChanges(context, '?decision=PENDING');
    expect(list.body).toHaveLength(1);
    expect(list.body[0].borrower.notificationEmail).toBe(LOGIN_EMAIL);
    expect(list.text).not.toContain('secret-hash');
    expect((await listChanges(context, '?decision=APPROVED')).body).toHaveLength(0);
  });

  it('keeps one request when the same address is asked again', async () => {
    const context = setup();
    const first = await ask(context, NEW_EMAIL);
    const second = await ask(context, NEW_EMAIL);

    expect(second.status).toBe(200);
    expect(second.body.created).toBe(false);
    expect(second.body.emailChangeId).toBe(first.body.emailChangeId);
    expect((await notifications(context)).body.items).toHaveLength(1);
  });

  it('replaces a pending request with a different address', async () => {
    const context = setup();
    const first = await ask(context, NEW_EMAIL);
    const second = await ask(context, 'other@example.com');

    expect(second.status).toBe(201);
    expect(second.body.emailChangeId).not.toBe(first.body.emailChangeId);
    expect((await listChanges(context)).body).toHaveLength(1);

    const old = await decide(context, first.body.emailChangeId, 'accept');
    expect(old.status).toBe(404);
    expect(old.body.error.code).toBe('email_change_not_found');
  });

  it('refuses the address emails already go to', async () => {
    const context = setup();
    const login = await ask(context, LOGIN_EMAIL.toUpperCase());
    expect(login.status).toBe(409);
    expect(login.body.error.code).toBe('email_unchanged');

    context.borrower.notificationEmail = NEW_EMAIL;
    expect((await ask(context, NEW_EMAIL)).status).toBe(409);
    // The login address is a real change back once emails go somewhere else.
    expect((await ask(context, LOGIN_EMAIL)).status).toBe(201);
  });

  it('refuses a bad address', async () => {
    const context = setup();
    expect((await ask(context, 'not-an-email')).status).toBe(400);
    expect((await ask(context, 'a'.repeat(250) + '@example.com')).status).toBe(400);
    expect(context.emailChange.rows).toHaveLength(0);
  });

  it('is for the right role only', async () => {
    const context = setup();
    const asBroker = await request(context.app)
      .post('/api/v1/borrower/email-changes')
      .set('Authorization', brokerAuth())
      .send({ newEmail: NEW_EMAIL });
    expect(asBroker.status).toBe(403);

    for (const path of ['', `/${MISSING_ID}/accept`, `/${MISSING_ID}/reject`]) {
      const url = '/api/v1/email-changes' + path;
      const send = path ? request(context.app).post(url) : request(context.app).get(url);
      expect((await send.set('Authorization', borrowerAuth())).status).toBe(403);
    }
  });
});

describe('deciding an email change', () => {
  it('accepts, and emails the consent link of the open case to the new address', async () => {
    const context = setup();
    const asked = await ask(context, NEW_EMAIL);
    const response = await decide(context, asked.body.emailChangeId, 'accept');

    expect(response.status).toBe(200);
    expect(response.body.emailChange.decision).toBe('APPROVED');
    expect(response.body.emailChange.borrower).toMatchObject({
      email: LOGIN_EMAIL,
      notificationEmail: NEW_EMAIL,
    });
    expect(response.text).not.toContain('secret-hash');
    expect(response.body.emails).toEqual([
      {
        intakeId: INTAKE_ID,
        caseName: 'Gurvir Singh - Burnaby',
        sentTo: NEW_EMAIL,
        error: null,
      },
    ]);
    expect(context.mailer.sent).toHaveLength(1);
    expect(context.mailer.sent[0].to).toBe(NEW_EMAIL);
    expect(context.mailer.sent[0].text).toContain(`Sign in with ${LOGIN_EMAIL}`);
    expect(context.mailer.sent[0].html).toContain(`Sign in with ${LOGIN_EMAIL}`);
  });

  it('sends nothing without an approved case', async () => {
    const context = setup({ caseStatus: null });
    // A request still waiting for the broker has no case yet.
    const pending = approvedIntake(context.borrower, 'OPEN');
    context.intakes.push({ ...pending, decision: 'PENDING', caseId: null, case: null });
    const asked = await ask(context, NEW_EMAIL);
    const response = await decide(context, asked.body.emailChangeId, 'accept');

    expect(response.body.emails).toEqual([]);
    expect(context.borrower.notificationEmail).toBe(NEW_EMAIL);
    expect(context.mailer.sent).toHaveLength(0);
  });

  it('sends nothing for a closed case', async () => {
    const context = setup({ caseStatus: 'CLOSED' });
    const asked = await ask(context, NEW_EMAIL);
    const response = await decide(context, asked.body.emailChangeId, 'accept');

    expect(response.body.emails).toEqual([]);
    expect(context.mailer.sent).toHaveLength(0);
  });

  it('stays accepted when the email fails or is not set up', async () => {
    const failing = setup();
    failing.mailer.fail = new Error('Resend is down');
    const first = await ask(failing, NEW_EMAIL);
    const response = await decide(failing, first.body.emailChangeId, 'accept');
    expect(response.status).toBe(200);
    expect(response.body.emails[0]).toMatchObject({ sentTo: NEW_EMAIL, error: 'Resend is down' });
    expect(failing.borrower.notificationEmail).toBe(NEW_EMAIL);

    const noMailer = setup({ email: false });
    const second = await ask(noMailer, NEW_EMAIL);
    const unsent = await decide(noMailer, second.body.emailChangeId, 'accept');
    expect(unsent.status).toBe(200);
    expect(unsent.body.emails[0].error).toContain('Email is not set up');
  });

  it('cannot be decided twice', async () => {
    const context = setup();
    const asked = await ask(context, NEW_EMAIL);
    await decide(context, asked.body.emailChangeId, 'accept');

    for (const action of ['accept', 'reject'] as const) {
      const again = await decide(context, asked.body.emailChangeId, action);
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('email_change_locked');
    }
    expect(context.mailer.sent).toHaveLength(1);
  });

  it('changes nothing on reject', async () => {
    const context = setup();
    const asked = await ask(context, NEW_EMAIL);
    const response = await decide(context, asked.body.emailChangeId, 'reject');

    expect(response.status).toBe(200);
    expect(response.body.decision).toBe('REJECTED');
    expect(context.borrower.notificationEmail).toBeNull();
    expect(context.mailer.sent).toHaveLength(0);
  });
});
