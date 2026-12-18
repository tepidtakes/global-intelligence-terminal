// Where a war's sides come from (server/wars.ts `SidesFrom`), shown under every view of sides: the
// Conflicts page, a war's own card, the wars on a country, state or armed group, and the map's "Sides in one war".
import { utcAt, type SidesFromView } from './sidesWords';

/** Where a war's sides come from: its Wikipedia article, linked to the exact revision read, the
 *  revision's date and when the terminal last found it current; "older copy" (not checked or read since)
 *  or "partial" (its latest revision gave no sides) with the reason in words, readable on a phone.
 *  The short form goes under a war's sides in a list, the long one on the war's own card. */
export function SidesFrom({ from, long = false }: { from?: SidesFromView | null; long?: boolean }) {
  if (!from) return null;
  const article = <a href={from.url} target="_blank" rel="noreferrer">“{from.title}” ↗</a>;
  const template = from.template && <> · infobox kept in <a href={from.template.url} target="_blank" rel="noreferrer">“{from.template.title}” ↗</a></>;
  const flags = (
    <>
      {from.stale && <span className="sidesFlag"><span className="lbadge warn">older copy</span> {from.stale}</span>}
      {from.partial && <span className="sidesFlag"><span className="lbadge warn">partial</span> {from.partial}</span>}
    </>
  );
  return long
    ? <div className="tiny muted sidesFrom">Sides from the infobox of Wikipedia’s {article} (revision of {utcAt(from.revisedAt)}; checked {utcAt(from.checkedAt, true)}). Community-maintained; CC BY-SA 4.0.{template}{flags}</div>
    : <div className="tiny muted sidesFrom">Sides: {article} · revision of {utcAt(from.revisedAt)} · checked {utcAt(from.checkedAt, true)}{template}{flags}</div>;
}
