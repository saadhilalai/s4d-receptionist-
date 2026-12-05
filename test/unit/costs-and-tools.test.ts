import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addToIndex,
  businessNameProblems,
  isValidClientId,
  renderClientFile,
  slugify,
  variableName,
} from '../../scripts/lib/client-files';
import { breakEvenMinutes, CAREFUL, LIKELY, monthlyCost, setupProfit } from '../../scripts/lib/costs-model';

describe('cost model (COSTS.md numbers)', () => {
  it('matches the table in COSTS.md', () => {
    expect(monthlyCost(100).total).toBe(27.15);
    expect(monthlyCost(300).total).toBe(58.15);
    expect(monthlyCost(600).total).toBe(104.65);
    expect(monthlyCost(100).profit).toBe(260.94);
    expect(monthlyCost(300).profit).toBe(229.94);
    expect(monthlyCost(600).profit).toBe(183.44);
    expect(monthlyCost(100, LIKELY).total).toBe(15.65);
    expect(setupProfit()).toBe(460.84);
  });

  it('adds up', () => {
    const c = monthlyCost(250);
    expect(c.phoneNumber + c.callMinutes + c.ai + c.texts + c.textingRegistration + c.hostingAndEmail).toBeCloseTo(c.total, 6);
    expect(monthlyCost(0).total).toBe(11.65); // fixed costs only
  });

  it('break-even is far above normal use', () => {
    const minutes = breakEvenMinutes(CAREFUL);
    expect(monthlyCost(minutes).profit).toBeGreaterThanOrEqual(0);
    expect(monthlyCost(minutes + 10).profit).toBeLessThan(0);
  });

  it('rejects nonsense', () => {
    expect(() => monthlyCost(-1)).toThrow();
  });
});

describe('npm run client:new helpers', () => {
  it('makes a clean id from a business name', () => {
    expect(slugify("Joe's Plumbing & Drain")).toBe('joes-plumbing-and-drain');
    expect(slugify('  A1 Roofing, LLC ')).toBe('a1-roofing-llc');
    const long = slugify('Bayou City Plumbing & Drain (example business)');
    expect(long.length).toBeLessThanOrEqual(40);
    expect(isValidClientId(long)).toBe(true);
    expect(isValidClientId('Bad Id')).toBe(false);
  });

  it('makes a valid code name', () => {
    expect(variableName('acme-plumbing')).toBe('acmePlumbing');
    expect(variableName('1-stop-hvac')).toBe('client1StopHvac');
  });

  it('refuses dangerous business names', () => {
    expect(businessNameProblems('Acme Air')).toEqual([]);
    expect(businessNameProblems('Bad */ name')).not.toEqual([]);
    expect(businessNameProblems('x')).not.toEqual([]);
  });

  it('fills in the real template', () => {
    const template = readFileSync(join(__dirname, '../../src/clients/_template.ts'), 'utf8');
    const out = renderClientFile(template, 'joes-plumbing', "Joe's Plumbing");
    expect(out).toContain("id: 'joes-plumbing'");
    expect(out).toContain("businessName: 'Joe\\'s Plumbing',");
    expect(out).not.toContain('__CLIENT_ID__');
    expect(out).not.toContain('__BUSINESS_NAME__');
    expect(out).toContain('CLIENT: Joe');
    expect(out).toContain('FILL IN'); // the rest still has to be filled in by a person
  });

  it('adds the client to the real list file, once', () => {
    const index = readFileSync(join(__dirname, '../../src/clients/index.ts'), 'utf8');
    const out = addToIndex(index, 'joes-plumbing');
    expect(out).toContain("import joesPlumbing from './joes-plumbing';");
    expect(out.indexOf('  joesPlumbing,')).toBeLessThan(out.indexOf('// new clients are added above this line'));
    expect(out.indexOf("import joesPlumbing")).toBeGreaterThan(out.indexOf('import demoHeatingAir'));
    expect(() => addToIndex(out, 'joes-plumbing')).toThrow(/already/);
    expect(() => addToIndex('export const ALL_CLIENTS = [];', 'x')).toThrow(/Could not find/);
  });
});
