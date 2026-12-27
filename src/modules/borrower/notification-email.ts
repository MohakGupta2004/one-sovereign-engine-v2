// The address our emails go to: the one a broker accepted, else the login email.
export function notificationEmailOf(borrower: { email: string; notificationEmail: string | null }) {
  return borrower.notificationEmail ?? borrower.email;
}
