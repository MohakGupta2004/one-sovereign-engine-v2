import { describe, expect, it } from 'bun:test';
import request from 'supertest';

import { loadConfig } from '../src/config';
import { AppError } from '../src/errors/app-error';
import type { Mailer, OutgoingEmail } from '../src/mail/mailer';
import { ResendMailer } from '../src/mail/mailer';
import { buildConsentEmail, consentLink } from '../src/modules/intake/consent-email';
import type { IntakeRepository, IntakeRow } from '../src/modules/intake/intake.repository';
import { borrowerAuth, brokerAuth, createTestApp } from './helpers/test-app';

const testEnv = {
  DATABASE_URL: 'postgresql://test@localhost:1/test',
  JWT_SECRET: 'test-secret-test-secret-123',
};

const APPROVED_ID = '01a2a112-4988-7304-8cb8-0d730f93a475';
const PENDING_ID = '01a2a112-4988-7304-8cb8-0d730f93a476';
const REJECTED_ID = '01a2a112-4988-7304-8cb8-0d730f93a477';
const MISSING_ID = '01a2a112-4988-7304-8cb8-0d730f93a478';
const CASE_ID = '01a2a112-4988-7304-8cb8-0d730f93a479';

function intakeRow(
  intakeId: string,
  decision: IntakeRow['decision'],
  extra: Partial<IntakeRow> = {},
): IntakeRow {
  const approved = decision === 'APPROVED';
  return {
    intakeId,
    decision,
    caseId: approved ? CASE_ID : null,
    caseName: 'Pramit Manna - Burnaby',
    transactionType: 'purchase',
    propertyCity: 'Burnaby',
    propertyProvince: 'BC',
    propertyType: null,
    propertyValue: null,
    downPayment: null,
    additionalFunds: null,
    fullName: null,
    email: 'typed-in-chat@example.com',
    borrower: {
      borrowerId: 'b-1',
      username: 'pramit',
      firstName: 'Pramit',
      lastName: 'Manna',
      email: 'borrower@example.com',
      phone: '+16045550100',
      passwordHash: 'x',
      createdAt: new Date(),
    },
    case: approved ? { caseId: CASE_ID, caseName: 'Pramit Manna - Burnaby', status: 'OPEN' } : null,
    consentEmailedAt: null,
    consentEmailedTo: null,
    consentEmailCount: 0,
    ...extra,
  } as unknown as IntakeRow;
}

// The email route reads with find and saves each send with recordConsentEmail. Each app gets its
// own copies, so one test's sends never show up in another.
function repositoryWith(source: IntakeRow[]): IntakeRepository {
  const rows = source.map((row) => ({ ...row }));
  return {
    find: async (intakeId) => rows.find((row) => row.intakeId === intakeId) ?? null,
    list: async () => rows,
    recordConsentEmail: async (intakeId, sentTo, sentAt) => {
      const row = rows.find((item) => item.intakeId === intakeId);
      if (!row) throw new Error('no such intake');
      row.consentEmailedAt = sentAt;
      row.consentEmailedTo = sentTo;
      row.consentEmailCount += 1;
      return row;
    },
    reject: async (intakeId) => {
      const row = rows.find((item) => item.intakeId === intakeId);
      if (!row) throw new Error('no such intake');
      row.decision = 'REJECTED';
      return row;
    },
    approve: async (intakeId) => {
      const row = rows.find((item) => item.intakeId === intakeId);
      if (!row) throw new Error('no such intake');
      row.decision = 'APPROVED';
      row.caseId = CASE_ID;
      row.case = {
        caseId: CASE_ID,
        caseName: 'Pramit Manna - Burnaby',
        status: 'OPEN',
      } as IntakeRow['case'];
      // A copy, as the database would give: it does not change when the send is saved later.
      return { ...row };
    },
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

const rows = [
  intakeRow(APPROVED_ID, 'APPROVED'),
  intakeRow(PENDING_ID, 'PENDING'),
  intakeRow(REJECTED_ID, 'REJECTED'),
];

describe('POST /api/v1/intakes/:intakeId/email', () => {
  it('emails the borrower the consent link of the case', async () => {
    const mailer = new FakeMailer();
    const app = createTestApp({ intake: repositoryWith(rows), mailer });

    const res = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth());

    expect(res.status).toBe(200);
    const link = `http://localhost:3002/cases/${CASE_ID}/consent`;
    expect(res.body).toMatchObject({
      sentTo: 'borrower@example.com',
      sentCount: 1,
      link,
      emailId: 'email-1',
    });
    expect(Number.isNaN(Date.parse(res.body.sentAt))).toBe(false);

    expect(mailer.sent).toHaveLength(1);
    const email = mailer.sent[0];
    // The account address, which is the one they sign in with, not the one typed in the chat.
    expect(email.to).toBe('borrower@example.com');
    expect(email.subject).toContain('consent');
    expect(email.html).toContain(`href="${link}"`);
    expect(email.text).toContain(link);
    expect(email.text).toContain('Hi Pramit,');
    expect(email.text).toContain('the home you are buying in Burnaby, BC');
  });

  it('saves each send, so the request still shows it after a reload', async () => {
    const app = createTestApp({ intake: repositoryWith(rows), mailer: new FakeMailer() });

    const first = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth());
    const second = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth());
    expect(first.body.sentCount).toBe(1);
    // Sending again is allowed: it is counted, and the last send is the one kept.
    expect(second.status).toBe(200);
    expect(second.body.sentCount).toBe(2);

    const reloaded = await request(app)
      .get(`/api/v1/intakes/${APPROVED_ID}`)
      .set('Authorization', brokerAuth());
    expect(reloaded.body).toMatchObject({
      consentEmailedTo: 'borrower@example.com',
      consentEmailedAt: second.body.sentAt,
      consentEmailCount: 2,
    });

    const list = await request(app).get('/api/v1/intakes').set('Authorization', brokerAuth());
    const listed = list.body.find((row: { intakeId: string }) => row.intakeId === APPROVED_ID);
    expect(listed.consentEmailCount).toBe(2);
  });

  it('does not save a send that failed', async () => {
    const mailer = new FakeMailer();
    mailer.fail = new Error('Resend is down');
    const app = createTestApp({ intake: repositoryWith(rows), mailer });

    const res = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth());
    expect(res.status).toBe(500);

    const reloaded = await request(app)
      .get(`/api/v1/intakes/${APPROVED_ID}`)
      .set('Authorization', brokerAuth());
    expect(reloaded.body).toMatchObject({
      consentEmailedAt: null,
      consentEmailedTo: null,
      consentEmailCount: 0,
    });
  });

  it('ignores a recipient or link sent in the body', async () => {
    const mailer = new FakeMailer();
    const app = createTestApp({ intake: repositoryWith(rows), mailer });

    const res = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth())
      .send({ to: 'someone-else@example.com', link: 'https://evil.example.com' });

    expect(res.status).toBe(200);
    expect(mailer.sent[0].to).toBe('borrower@example.com');
    expect(mailer.sent[0].html).not.toContain('evil.example.com');
  });

  it('answers 409 while the request waits for a decision', async () => {
    const mailer = new FakeMailer();
    const app = createTestApp({ intake: repositoryWith(rows), mailer });

    const res = await request(app)
      .post(`/api/v1/intakes/${PENDING_ID}/email`)
      .set('Authorization', brokerAuth());

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('no_case');
    expect(res.body.error.message).toContain('Approve the request first');
    expect(mailer.sent).toHaveLength(0);
  });

  it('answers 409 for a rejected request', async () => {
    const app = createTestApp({ intake: repositoryWith(rows), mailer: new FakeMailer() });

    const res = await request(app)
      .post(`/api/v1/intakes/${REJECTED_ID}/email`)
      .set('Authorization', brokerAuth());

    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('rejected');
  });

  it('answers 404 for an unknown request and 400 for a bad id', async () => {
    const app = createTestApp({ intake: repositoryWith(rows), mailer: new FakeMailer() });

    const missing = await request(app)
      .post(`/api/v1/intakes/${MISSING_ID}/email`)
      .set('Authorization', brokerAuth());
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('intake_not_found');

    const bad = await request(app)
      .post('/api/v1/intakes/not-a-uuid/email')
      .set('Authorization', brokerAuth());
    expect(bad.status).toBe(400);
  });

  it('answers 503 when email is not set up', async () => {
    // testConfig has no RESEND_API_KEY, so no mailer is made.
    const app = createTestApp({ intake: repositoryWith(rows) });

    const res = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth());

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('email_unavailable');
  });

  it('passes on why the email was not sent', async () => {
    const mailer = new FakeMailer();
    const failure = await new ResendMailer('re_test', 'A <a@example.com>', async () =>
      Response.json(
        { statusCode: 403, name: 'validation_error', message: 'Domain not verified.' },
        { status: 403 },
      ),
    )
      .send({ to: 'x@example.com', subject: 's', html: 'h', text: 't' })
      .catch((error: Error) => error);
    mailer.fail = failure as Error;
    const app = createTestApp({ intake: repositoryWith(rows), mailer });

    const res = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', brokerAuth());

    expect(res.status).toBe(502);
    expect(res.body.error).toEqual({
      code: 'email_not_sent',
      message: 'The email was not sent: Domain not verified.',
    });
  });

  it('is for brokers only', async () => {
    const mailer = new FakeMailer();
    const app = createTestApp({ intake: repositoryWith(rows), mailer });

    const noToken = await request(app).post(`/api/v1/intakes/${APPROVED_ID}/email`);
    expect(noToken.status).toBe(401);

    const borrower = await request(app)
      .post(`/api/v1/intakes/${APPROVED_ID}/email`)
      .set('Authorization', borrowerAuth());
    expect(borrower.status).toBe(403);
    expect(mailer.sent).toHaveLength(0);
  });
});

describe('approving and rejecting a request', () => {
  // A pending request whose updates go somewhere other than the login address.
  function pendingRows() {
    const row = intakeRow(PENDING_ID, 'PENDING');
    row.borrower = { ...row.borrower, notificationEmail: 'updates@example.com' };
    return [row];
  }

  function approve(app: ReturnType<typeof createTestApp>) {
    return request(app)
      .post(`/api/v1/intakes/${PENDING_ID}/approve`)
      .set('Authorization', brokerAuth());
  }

  it('emails the consent link once, and answers with the saved send', async () => {
    const mailer = new FakeMailer();
    const app = createTestApp({ intake: repositoryWith(pendingRows()), mailer });

    const res = await approve(app);

    expect(res.status).toBe(200);
    expect(res.body.emailError).toBeNull();
    expect(res.body.intake).toMatchObject({
      decision: 'APPROVED',
      consentEmailedTo: 'updates@example.com',
      consentEmailCount: 1,
    });
    expect(Number.isNaN(Date.parse(res.body.intake.consentEmailedAt))).toBe(false);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe('updates@example.com');
    expect(mailer.sent[0].text).toContain(`/cases/${CASE_ID}/consent`);
  });

  it('still approves when the email fails, and records nothing as sent', async () => {
    const mailer = new FakeMailer();
    mailer.fail = new Error('Resend is down');
    const app = createTestApp({ intake: repositoryWith(pendingRows()), mailer });

    const res = await approve(app);

    expect(res.status).toBe(200);
    expect(res.body.emailError).toBe('The email could not be sent.');
    expect(res.body.intake).toMatchObject({
      decision: 'APPROVED',
      consentEmailedAt: null,
      consentEmailedTo: null,
      consentEmailCount: 0,
    });
  });

  it('passes on why Resend refused the email', async () => {
    const mailer = new FakeMailer();
    mailer.fail = new AppError(
      502,
      'email_not_sent',
      'The email was not sent: Domain not verified.',
    );
    const app = createTestApp({ intake: repositoryWith(pendingRows()), mailer });

    const res = await approve(app);

    expect(res.status).toBe(200);
    expect(res.body.emailError).toBe('The email was not sent: Domain not verified.');
  });

  it('still approves when email is not set up', async () => {
    const app = createTestApp({ intake: repositoryWith(pendingRows()) });

    const res = await approve(app);

    expect(res.status).toBe(200);
    expect(res.body.emailError).toContain('not set up');
    expect(res.body.intake).toMatchObject({ decision: 'APPROVED', consentEmailCount: 0 });
  });

  it('sends nothing on rejection', async () => {
    const mailer = new FakeMailer();
    const app = createTestApp({ intake: repositoryWith(pendingRows()), mailer });

    const res = await request(app)
      .post(`/api/v1/intakes/${PENDING_ID}/reject`)
      .set('Authorization', brokerAuth());

    expect(res.status).toBe(200);
    expect(res.body.decision).toBe('REJECTED');
    expect(mailer.sent).toHaveLength(0);
  });
});

describe('ResendMailer', () => {
  it('posts the email to Resend with the key and sender', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const mailer = new ResendMailer(
      're_123',
      'RealtyGenie <no-reply@example.com>',
      async (url, init) => {
        calls.push({ url, init });
        return Response.json({ id: 'abc' });
      },
    );

    const result = await mailer.send({
      to: 'b@example.com',
      subject: 'S',
      html: '<p>H</p>',
      text: 'T',
    });

    expect(result).toEqual({ id: 'abc' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_123');
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      from: 'RealtyGenie <no-reply@example.com>',
      to: ['b@example.com'],
      subject: 'S',
      html: '<p>H</p>',
      text: 'T',
    });
  });

  it('turns a network failure into a 502', async () => {
    const mailer = new ResendMailer('re_123', 'A <a@example.com>', async () => {
      throw new TypeError('fetch failed');
    });
    const error = await mailer
      .send({ to: 'b@example.com', subject: 'S', html: 'H', text: 'T' })
      .catch((e) => e);
    expect(error.status).toBe(502);
    expect(error.message).toBe('The email was not sent: the server could not reach Resend.');
  });

  it('turns a non-JSON error into a 502 with the status', async () => {
    const mailer = new ResendMailer(
      're_123',
      'A <a@example.com>',
      async () => new Response('oops', { status: 500 }),
    );
    const error = await mailer
      .send({ to: 'b@example.com', subject: 'S', html: 'H', text: 'T' })
      .catch((e) => e);
    expect(error.status).toBe(502);
    expect(error.message).toBe('The email was not sent: Resend answered 500.');
  });
});

describe('consent email', () => {
  it('escapes what the borrower typed', () => {
    const row = intakeRow(APPROVED_ID, 'APPROVED', {
      propertyCity: '<script>alert(1)</script>',
    } as Partial<IntakeRow>);
    row.borrower.firstName = 'Pr<b>amit';
    const email = buildConsentEmail(
      row,
      'b@example.com',
      consentLink('http://localhost:3002', CASE_ID),
    );

    expect(email.html).not.toContain('<script>');
    expect(email.html).not.toContain('Pr<b>amit');
    expect(email.html).toContain('Pr&lt;b&gt;amit');
    expect(email.html).toContain('&lt;script&gt;');
  });

  it('never says the mortgage is approved', () => {
    const email = buildConsentEmail(
      intakeRow(APPROVED_ID, 'APPROVED'),
      'b@example.com',
      'http://x/cases/1/consent',
    );
    expect(email.text.toLowerCase()).not.toContain('approved');
    expect(email.html.toLowerCase()).not.toContain('approved');
  });

  it('words a refinance and a request with no place', () => {
    const refinance = buildConsentEmail(
      intakeRow(APPROVED_ID, 'APPROVED', { transactionType: 'refinance' } as Partial<IntakeRow>),
      'b@example.com',
      'http://x',
    );
    expect(refinance.text).toContain('refinancing your home in Burnaby, BC');

    const unknown = buildConsentEmail(
      intakeRow(APPROVED_ID, 'APPROVED', {
        transactionType: null,
        propertyCity: null,
        propertyProvince: null,
      } as Partial<IntakeRow>),
      'b@example.com',
      'http://x',
    );
    expect(unknown.text).toContain('Thanks for telling us about your mortgage request.');
  });

  it('keeps a trailing slash out of the link', () => {
    const config = loadConfig({ ...testEnv, BORROWER_APP_URL: 'https://app.example.com/' });
    expect(config.BORROWER_APP_URL).toBe('https://app.example.com');
    expect(consentLink(config.BORROWER_APP_URL, 'c-1')).toBe(
      'https://app.example.com/cases/c-1/consent',
    );
  });
});
