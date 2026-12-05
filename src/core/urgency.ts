/**
 * Emergency detection.
 *
 * Two levels:
 * - "safety": danger to people (gas smell, fire, smoke, sparks, carbon monoxide).
 *   The caller is told to get safe and call 911 / the gas company FIRST, and the owner gets an URGENT text.
 * - "urgent": the job can't wait (no AC in the hot months, no heat in the cold months, flooding,
 *   burst pipe, sewage, no power, roof caved in, caller says "emergency"). Owner gets an URGENT text.
 *
 * The AI also flags emergencies itself during the call. This keyword check is a backstop that runs
 * on every transcript and text message, so an emergency is never missed because the AI forgot.
 * We only scan what the CALLER said, never the assistant (the assistant talks about gas safety too).
 * When in doubt we lean towards urgent: a false alarm costs one extra text.
 */

export type UrgencyLevel = 'none' | 'urgent' | 'safety';

export interface UrgencyResult {
  level: UrgencyLevel;
  /** Short reasons for the owner, e.g. "Gas smell". */
  reasons: string[];
}

export interface UrgencyOptions {
  /** Month 1-12 in the client's time zone (for seasonal AC/heat rules). */
  month: number;
  noAcUrgentMonths?: number[];
  noHeatUrgentMonths?: number[];
  extraKeywords?: string[];
}

/** What the assistant (and safety texts) tell a caller in danger. */
export const SAFETY_INSTRUCTIONS =
  "If you smell gas or see sparks, smoke or fire, please get everyone out of the building right now and call 911. For a gas smell, also call your gas company's emergency line once you're outside. Don't flip switches or use anything that could make a spark. Once you're safe, we'll call you right back.";

interface Rule {
  level: Exclude<UrgencyLevel, 'none'>;
  reason: string;
  pattern: RegExp;
  season?: 'ac' | 'heat';
}

const RULES: Rule[] = [
  // ---- Safety: tell caller to get out and call 911 ----
  {
    level: 'safety',
    reason: 'Gas smell / gas leak',
    pattern:
      /\b(smell(s|ing)? (like )?(natural )?gas|gas smell|smell of gas|gas leak(ing)?|leaking gas|gas is leaking|rotten eggs?( smell)?|huele a gas|olor a gas|fuga de gas)\b/,
  },
  {
    level: 'safety',
    reason: 'Fire or smoke',
    pattern:
      /\b(on fire|fire|flames?|smoke(?! detector)|smoking|smoky|smoke (detector|alarm) (is )?(going off|sounding)|burning smell|smells? (like )?burning|something(s| is)? burning|(wires?|outlet|plug|breaker|panel) (is |are )?melting|incendio|fuego|humo)\b/,
  },
  {
    level: 'safety',
    reason: 'Sparks / electrical hazard',
    pattern:
      /\b(sparks?|sparking|arcing|outlet (is )?(hot|melting|melted|burning)|got shocked|getting shocked|electrocuted|live wire|exposed wires?|chispas?)\b/,
  },
  {
    level: 'safety',
    reason: 'Carbon monoxide',
    pattern: /\b(carbon monoxide|monoxide|co (alarm|detector)( is)? (going off|beeping|sounding)|mon[oó]xido)\b/,
  },

  // ---- Urgent: owner should call back right away ----
  {
    level: 'urgent',
    reason: 'No AC in hot weather',
    season: 'ac',
    pattern:
      /\b(no ac|ac( unit| system)? (is |has |just )?(not working|not cooling|not turning on|isnt working|isnt cooling|stopped|quit|died|dead|broke|broken|out|down|went out|went down|gave out)|ac( unit| system)? (wont|doesnt|does not|will not) (work|turn on|cool|come on|start)|(not|isnt|stopped|quit) cooling|blowing (hot|warm) air|no (cold|cool) air|no hay aire|sin aire|no enfria|(9\d|1[01]\d) degrees (inside|in the house|in here|in my house))\b/,
  },
  {
    level: 'urgent',
    reason: 'No heat in cold weather',
    season: 'heat',
    pattern:
      /\b(no heat|heat(er| pump)? (is |has |just )?(not working|isnt working|stopped|quit|out|broke|broken|died|went out)|heat(er| pump)? (wont|doesnt|does not|will not) (work|turn on|come on|start)|furnace (is |has |just )?(not working|isnt working|stopped|quit|out|broke|broken|died|went out)|furnace (wont|doesnt|does not|will not) (work|turn on|come on|start|light)|freezing (in here|inside|in the house)|sin calefaccion|no hay calefaccion)\b/,
  },
  {
    level: 'urgent',
    reason: 'Flooding / major water leak',
    pattern:
      /\b(flood(ing|ed)?|water everywhere|burst pipe|pipe (burst|broke|broken|busted|exploded)|busted pipe|water (is )?(pouring|gushing|spraying|pooling)|water coming (through|from) (the )?ceiling|ceiling (is )?(leaking|caving|sagging)|water leaking from the ceiling|sewage|sewer (is )?back(ed|ing)? up|backed up sewer|toilet (is )?overflowing|overflowing|water heater (burst|is leaking|leaking)|inundacion|se inundo)\b/,
  },
  {
    level: 'urgent',
    reason: 'No power or no water',
    pattern: /\b(no power|power (is )?out|lost power|no electricity|no water(?! (leak|leaks|leaking|damage|on the floor))|sin luz|sin agua)\b/,
  },
  {
    level: 'urgent',
    reason: 'Roof damage / active leak',
    pattern: /\b(tree (fell )?on (the|my|our) (roof|house)|roof (is )?(caved|collapsed|caving)|hole in (the|my|our) roof|active leak|tarp)\b/,
  },
  {
    level: 'urgent',
    reason: 'Caller said it is an emergency',
    pattern: /\b(emergency(?! (fee|fees|charge|charges|rate|rates|price|prices|pricing))|emergencia|urgent|urgente)\b/,
  },
];

/** If someone vulnerable is affected, no-AC / no-heat is urgent in any month. */
const VULNERABLE =
  /\b(elderly|my (mom|mother|dad|father|grandma|grandmother|grandpa|grandfather)|grandparents?|baby|newborn|infant|pregnant|oxygen|medical condition|disabled|heat stroke|bedridden|dialysis)\b/;

const NEGATORS = new Set([
  'no', 'not', 'dont', 'doesnt', 'didnt', 'isnt', 'arent', 'wasnt', 'never', 'without', 'nothing', 'nobody', 'nope', 'ningun', 'ninguna', 'nada',
]);

/** Lowercase, unify spellings, mark clause breaks with "|" so negation doesn't leak across sentences. */
export function normalizeForMatching(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip accents: calefacción -> calefaccion
    .replace(/[‘’']/g, '') // don't -> dont, it's -> its
    .replace(/\ba\s*\/\s*c\b|\ba\.c\.?/g, 'ac')
    .replace(/\bair[\s-]?condition(er|ers|ing)\b|\baircon\b/g, 'ac')
    .replace(/\bheating\b/g, 'heat')
    .replace(/[.,!?;:\n]+/g, ' | ')
    .replace(/[^a-z0-9| ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True if one of the 3 words before `index` (within the same clause) is a negation. */
function isNegated(normalized: string, index: number): boolean {
  const before = normalized.slice(0, index);
  const clause = before.slice(before.lastIndexOf('|') + 1);
  const words = clause.trim().split(' ').filter(Boolean).slice(-3);
  return words.some((w) => NEGATORS.has(w));
}

function findUnnegated(normalized: string, pattern: RegExp): boolean {
  const re = new RegExp(pattern.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    // Phrases that already contain "no" (e.g. "no heat") are checked for a negation *before* them.
    if (!isNegated(normalized, m.index)) return true;
    if (m[0].length === 0) re.lastIndex++;
  }
  return false;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function detectUrgency(text: string | string[], opts: UrgencyOptions): UrgencyResult {
  const raw = Array.isArray(text) ? text.join(' | ') : text;
  const normalized = normalizeForMatching(raw);
  if (!normalized) return { level: 'none', reasons: [] };

  const acMonths = opts.noAcUrgentMonths ?? [4, 5, 6, 7, 8, 9, 10];
  const heatMonths = opts.noHeatUrgentMonths ?? [11, 12, 1, 2, 3];
  const vulnerable = findUnnegated(normalized, VULNERABLE);

  const reasons: string[] = [];
  let level: UrgencyLevel = 'none';
  const raise = (l: Exclude<UrgencyLevel, 'none'>, reason: string) => {
    if (!reasons.includes(reason)) reasons.push(reason);
    if (l === 'safety' || level === 'none') level = l;
  };

  for (const rule of RULES) {
    if (!findUnnegated(normalized, rule.pattern)) continue;
    if (rule.season) {
      const months = rule.season === 'ac' ? acMonths : heatMonths;
      if (months.includes(opts.month)) raise(rule.level, rule.reason);
      else if (vulnerable) raise(rule.level, `${rule.reason.replace(/ in (hot|cold) weather/, '')} (vulnerable person in the home)`);
      continue;
    }
    raise(rule.level, rule.reason);
  }

  for (const kw of opts.extraKeywords ?? []) {
    const k = normalizeForMatching(kw);
    if (k && findUnnegated(normalized, new RegExp(`\\b${escapeRegExp(k)}\\b`))) raise('urgent', `Mentioned "${kw}"`);
  }

  if (vulnerable && level !== 'none') reasons.push('Vulnerable person mentioned');
  return { level, reasons };
}

/** Combine two results (e.g. AI flag + keyword backstop), keeping the most serious level. */
export function mergeUrgency(a: UrgencyResult, b: UrgencyResult): UrgencyResult {
  const rank: Record<UrgencyLevel, number> = { none: 0, urgent: 1, safety: 2 };
  const level = rank[a.level] >= rank[b.level] ? a.level : b.level;
  return { level, reasons: [...new Set([...a.reasons, ...b.reasons])] };
}
