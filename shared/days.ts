// Calendar days written YYYY-MM-DD, shared by the server (server/today.ts) and the pages
// (src/pages/TodayPage.tsx), so a date that does not exist is refused the same way in both.

/** A real calendar day written YYYY-MM-DD: 2028-02-29 is one; 2027-02-29, 2026-02-30 and 2026-13-45 are not.
 *  (The Date.parse test comes first: new Date('2026-13-45T12:00:00Z').toISOString() throws.) */
export const isRealDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`))
  && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
