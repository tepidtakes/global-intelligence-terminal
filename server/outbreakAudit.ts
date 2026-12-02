// WHO's emergencies of international concern in the consistency audit: the hand-kept list's rows that
// need a look (a newer WHO statement the terminal could not read, no statement for six months, WHO's
// statements unread for a month) and a declaration the list does not have. The hourly audit-to-feed job
// records them as changes at importance 5 (category schedule-ending), so the default rule hears them.
// A module of its own, so the hazards checks need not load the audit (it reads the calendars and lists).
import { registerAuditCheck } from './consistency.js';
import { emergencyIssues } from './outbreaks.js';

registerAuditCheck(() => emergencyIssues());
