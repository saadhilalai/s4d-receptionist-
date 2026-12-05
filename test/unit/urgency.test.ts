import { describe, expect, it } from 'vitest';
import { detectUrgency, mergeUrgency, normalizeForMatching } from '../../src/core/urgency';

const JULY = { month: 7 };
const JANUARY = { month: 1 };

describe('detectUrgency: safety hazards (tell caller to call 911)', () => {
  it.each([
    'I smell gas in the kitchen',
    'there is a gas smell near the water heater',
    'it smells like rotten eggs',
    'I think we have a gas leak',
    'huele a gas en la cocina',
    'the furnace is making smoke',
    'something is burning in the attic',
    'there are sparks coming from the outdoor unit',
    'the outlet is melting',
    'our carbon monoxide alarm keeps going off',
    'the breaker panel was on fire',
  ])('"%s" is a safety hazard', (text) => {
    expect(detectUrgency(text, JULY).level).toBe('safety');
  });

  it('gives a readable reason', () => {
    expect(detectUrgency('I smell gas', JULY).reasons).toContain('Gas smell / gas leak');
  });
});

describe('detectUrgency: urgent jobs', () => {
  it.each([
    ['my AC is not working', JULY],
    ["the a/c isn't cooling at all", JULY],
    ['no air conditioning and it is 95 degrees inside', JULY],
    ['the air conditioner went out last night', JULY],
    ['the unit is blowing warm air', JULY],
    ['we have no heat', JANUARY],
    ['the furnace stopped working', JANUARY],
    ['pipe burst and water everywhere', JULY],
    ['the garage is flooding', JANUARY],
    ['sewer is backing up into the tub', JULY],
    ['this is an emergency', JANUARY],
    ['no hay aire y hace mucho calor', JULY],
  ] as const)('"%s" is urgent', (text, opts) => {
    expect(detectUrgency(text, opts).level).toBe('urgent');
  });

  it('no AC is not automatically urgent in winter', () => {
    expect(detectUrgency('my AC is not working', JANUARY).level).toBe('none');
  });

  it('no heat is not automatically urgent in summer', () => {
    expect(detectUrgency('the heater is not working', JULY).level).toBe('none');
  });

  it('a vulnerable person makes no-AC urgent in any month', () => {
    const r = detectUrgency('my AC is out and my elderly mother lives with me', JANUARY);
    expect(r.level).toBe('urgent');
    expect(r.reasons.join(' ')).toMatch(/vulnerable/i);
  });

  it('uses client months', () => {
    expect(detectUrgency('no ac', { month: 3, noAcUrgentMonths: [3] }).level).toBe('urgent');
  });

  it('client extra keywords trigger urgent', () => {
    const r = detectUrgency('water is dripping on the bed', { month: 7, extraKeywords: ['dripping on the bed'] });
    expect(r.level).toBe('urgent');
    expect(r.reasons[0]).toContain('dripping on the bed');
  });
});

describe('detectUrgency: avoids obvious false alarms', () => {
  it.each([
    'I need a tune-up for my AC before summer',
    "there's no gas smell, I just want a quote",
    "I don't smell gas or anything",
    "it's not an emergency, whenever you can",
    'how much is the emergency fee?',
    'can you replace my thermostat',
    'my smoke detector needs a battery',
    'no water leak, just a noisy unit',
  ])('"%s" is not urgent', (text) => {
    expect(detectUrgency(text, JULY).level).toBe('none');
  });

  it('negation does not leak across sentences', () => {
    expect(detectUrgency("No. The AC is not working.", JULY).level).toBe('urgent');
  });

  it('safety wins over urgent', () => {
    expect(detectUrgency('no AC and I smell gas', JULY).level).toBe('safety');
  });

  it('empty text is fine', () => {
    expect(detectUrgency('', JULY)).toEqual({ level: 'none', reasons: [] });
  });
});

describe('helpers', () => {
  it('normalizes spellings', () => {
    expect(normalizeForMatching("The A/C isn't working!")).toBe('the ac isnt working |');
  });

  it('mergeUrgency keeps the most serious level', () => {
    const m = mergeUrgency({ level: 'urgent', reasons: ['a'] }, { level: 'safety', reasons: ['b'] });
    expect(m).toEqual({ level: 'safety', reasons: ['a', 'b'] });
  });
});
