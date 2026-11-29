// Correlates of War (COW) state codes → the terminal's three-letter country codes. The Powell &
// Thyne coup list names countries by COW code ("ccode"); every state in the COW system since 1950
// is here, so a coup in a country the list has never had before still finds its country.
//
// A state that no longer exists is not today's country. Its code is given the country the list
// files it with (North and South Yemen → Yemen, the Republic of Vietnam → Vietnam, East and West
// Germany → Germany…) only so its attempts can be found from there; `was` names the state and
// `ended` the year it ended, and the screens show the attempt under that name, counted apart from
// the present-day country's own. Two codes changed state without changing number, so the date
// decides (`cowAt`): 365 before 26 December 1991 is the Soviet Union (the August 1991 attempt in
// Moscow), 345 before 5 June 2006 is Yugoslavia (Serbia and Montenegro from 2003). States that
// continue under the same name are the same state (Sudan before 2011, Ethiopia before 1993).
// Kosovo is UNK, as in the rest of the terminal. Codes follow the COW State System Membership list
// (v2016) and the codes the coup list itself uses.

export interface CowState {
  iso3: string;
  /** The former state, when the code (on that date) is for one that no longer exists. */
  was?: string;
  /** The year that former state ended. */
  ended?: number;
}

const T: Record<number, string | CowState> = {
  // Americas
  2: 'USA', 20: 'CAN', 31: 'BHS', 40: 'CUB', 41: 'HTI', 42: 'DOM', 51: 'JAM', 52: 'TTO', 53: 'BRB', 54: 'DMA', 55: 'GRD', 56: 'LCA', 57: 'VCT', 58: 'ATG', 60: 'KNA',
  70: 'MEX', 80: 'BLZ', 90: 'GTM', 91: 'HND', 92: 'SLV', 93: 'NIC', 94: 'CRI', 95: 'PAN', 100: 'COL', 101: 'VEN', 110: 'GUY', 115: 'SUR', 130: 'ECU', 135: 'PER',
  140: 'BRA', 145: 'BOL', 150: 'PRY', 155: 'CHL', 160: 'ARG', 165: 'URY',
  // Europe
  200: 'GBR', 205: 'IRL', 210: 'NLD', 211: 'BEL', 212: 'LUX', 220: 'FRA', 221: 'MCO', 223: 'LIE', 225: 'CHE', 230: 'ESP', 232: 'AND', 235: 'PRT',
  255: 'DEU', 260: { iso3: 'DEU', was: 'West Germany (German Federal Republic)', ended: 1990 }, 265: { iso3: 'DEU', was: 'East Germany (German Democratic Republic)', ended: 1990 },
  290: 'POL', 305: 'AUT', 310: 'HUN', 315: { iso3: 'CZE', was: 'Czechoslovakia', ended: 1992 }, 316: 'CZE', 317: 'SVK', 325: 'ITA', 331: 'SMR', 338: 'MLT', 339: 'ALB', 341: 'MNE',
  343: 'MKD', 344: 'HRV', 345: 'SRB', 346: 'BIH', 347: 'UNK', 349: 'SVN', 350: 'GRC', 352: 'CYP', 355: 'BGR', 359: 'MDA', 360: 'ROU', 365: 'RUS', 366: 'EST',
  367: 'LVA', 368: 'LTU', 369: 'UKR', 370: 'BLR', 371: 'ARM', 372: 'GEO', 373: 'AZE', 375: 'FIN', 380: 'SWE', 385: 'NOR', 390: 'DNK', 395: 'ISL',
  // Africa
  402: 'CPV', 403: 'STP', 404: 'GNB', 411: 'GNQ', 420: 'GMB', 432: 'MLI', 433: 'SEN', 434: 'BEN', 435: 'MRT', 436: 'NER', 437: 'CIV', 438: 'GIN', 439: 'BFA',
  450: 'LBR', 451: 'SLE', 452: 'GHA', 461: 'TGO', 471: 'CMR', 475: 'NGA', 481: 'GAB', 482: 'CAF', 483: 'TCD', 484: 'COG', 490: 'COD', 500: 'UGA', 501: 'KEN',
  510: 'TZA', 511: { iso3: 'TZA', was: 'Zanzibar', ended: 1964 }, 516: 'BDI', 517: 'RWA', 520: 'SOM', 522: 'DJI', 530: 'ETH', 531: 'ERI', 540: 'AGO', 541: 'MOZ', 551: 'ZMB',
  552: 'ZWE', 553: 'MWI', 560: 'ZAF', 565: 'NAM', 570: 'LSO', 571: 'BWA', 572: 'SWZ', 580: 'MDG', 581: 'COM', 590: 'MUS', 591: 'SYC', 600: 'MAR', 615: 'DZA',
  616: 'TUN', 620: 'LBY', 625: 'SDN', 626: 'SSD',
  // Middle East
  630: 'IRN', 640: 'TUR', 645: 'IRQ', 651: 'EGY', 652: 'SYR', 660: 'LBN', 663: 'JOR', 666: 'ISR', 670: 'SAU',
  678: { iso3: 'YEM', was: 'North Yemen (Yemen Arab Republic)', ended: 1990 }, 679: 'YEM', 680: { iso3: 'YEM', was: 'South Yemen (People’s Democratic Republic of Yemen)', ended: 1990 },
  690: 'KWT', 692: 'BHR', 694: 'QAT', 696: 'ARE', 698: 'OMN',
  // Asia
  700: 'AFG', 701: 'TKM', 702: 'TJK', 703: 'KGZ', 704: 'UZB', 705: 'KAZ', 710: 'CHN', 712: 'MNG', 713: 'TWN', 731: 'PRK', 732: 'KOR', 740: 'JPN', 750: 'IND',
  760: 'BTN', 770: 'PAK', 771: 'BGD', 775: 'MMR', 780: 'LKA', 781: 'MDV', 790: 'NPL', 800: 'THA', 811: 'KHM', 812: 'LAO', 816: 'VNM',
  817: { iso3: 'VNM', was: 'South Vietnam (Republic of Vietnam)', ended: 1975 }, 820: 'MYS', 830: 'SGP', 835: 'BRN', 840: 'PHL', 850: 'IDN', 860: 'TLS',
  // Oceania
  900: 'AUS', 910: 'PNG', 920: 'NZL', 935: 'VUT', 940: 'SLB', 946: 'KIR', 947: 'TUV', 950: 'FJI', 955: 'TON', 970: 'NRU', 983: 'MHL', 986: 'PLW', 987: 'FSM', 990: 'WSM',
};

export const COW_STATES: ReadonlyMap<number, CowState> = new Map(Object.entries(T).map(([k, v]) => [Number(k), typeof v === 'string' ? { iso3: v } : v]));

/** Codes whose state changed while the number stayed: before `until` (an ISO date) the code stood for
 *  a state that no longer exists. */
const EARLIER: Record<number, { until: string; was: string; ended: number }[]> = {
  365: [{ until: '1991-12-26', was: 'Soviet Union (USSR)', ended: 1991 }],
  345: [{ until: '2006-06-05', was: 'Yugoslavia (Serbia and Montenegro from 2003)', ended: 2006 }],
};
/** The state a COW code stood for on a date ('1991-08-21', or '1991-08' when the day is not known),
 *  or undefined for a code not in the table. */
export function cowAt(ccode: number, date?: string): CowState | undefined {
  const s = COW_STATES.get(ccode);
  const e = s && date ? EARLIER[ccode]?.find((x) => date < x.until) : undefined;
  return e ? { iso3: s!.iso3, was: e.was, ended: e.ended } : s;
}
/** The country a COW code stands for today, or undefined for a code not in the table. */
export const cowToIso3 = (ccode: number) => COW_STATES.get(ccode);
/** Countries the COW system counts as states (the coup list covers these; territories are not in it). */
export const COW_ISO3: ReadonlySet<string> = new Set([...COW_STATES.values()].map((s) => s.iso3));
