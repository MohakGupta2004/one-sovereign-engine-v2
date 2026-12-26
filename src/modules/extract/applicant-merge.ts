import type { Application } from '../../generated/prisma/client';
import type { NewApplication } from './extract.repository';

export function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export type MergePlan = {
  keep: { applicationId: string; assignmentRole: NewApplication['assignmentRole'] }[];
  create: NewApplication[];
  deleteIds: string[];
};

// Matches the people read from the documents to the rows of a case by name,
// so a person who is already there keeps their income, credit score and net worth.
export function planMerge(existing: Application[], people: NewApplication[]): MergePlan {
  const plan: MergePlan = { keep: [], create: [], deleteIds: [] };
  const unmatched = [...existing];

  for (const person of people) {
    const name = normalizeName(person.name);
    const index = unmatched.findIndex((row) => normalizeName(row.name) === name);
    if (index === -1) {
      plan.create.push(person);
      continue;
    }
    const row = unmatched[index];
    // A role read before (from the assignment agreement, or set by the broker) is kept when this
    // read has none.
    plan.keep.push({
      applicationId: row.applicationId,
      assignmentRole: person.assignmentRole ?? row.assignmentRole,
    });
    unmatched.splice(index, 1);
  }

  for (const row of unmatched) {
    plan.deleteIds.push(row.applicationId);
  }
  return plan;
}
