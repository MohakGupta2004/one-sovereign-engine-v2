import { describe, expect, it } from 'bun:test';

import type { Application } from '../src/generated/prisma/client';
import { planMerge } from '../src/modules/extract/applicant-merge';

function row(
  applicationId: string,
  name: string,
  assignmentRole: Application['assignmentRole'],
): Application {
  return { applicationId, name, assignmentRole } as Application;
}

describe('planMerge', () => {
  it('keeps a role already on the case when the new read has none', () => {
    const plan = planMerge(
      [row('a', 'John Smith', 'ASSIGNOR')],
      [{ name: 'JOHN SMITH', assignmentRole: null }],
    );
    expect(plan.keep).toEqual([{ applicationId: 'a', assignmentRole: 'ASSIGNOR' }]);
  });

  it('takes the role the new read states', () => {
    const plan = planMerge(
      [row('a', 'John Smith', null)],
      [{ name: 'John Smith', assignmentRole: 'ASSIGNEE' }],
    );
    expect(plan.keep).toEqual([{ applicationId: 'a', assignmentRole: 'ASSIGNEE' }]);
  });
});
