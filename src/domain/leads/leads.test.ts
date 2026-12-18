import { describe, expect, it } from 'vitest';
import { INQUIRY_IMPORT_MAX_ROWS } from '../../contract';
import { META_VARIANTS, metaFixture } from '../../test/meta-fixtures';
import { campaignKeyOf } from './campaign';
import { CsvError, decodeCsv, parseCsv } from './csv';
import {
  cleanLeadId,
  mapMetaRows,
  neutralise,
  normaliseHeader,
  normaliseIndianMobile,
  parseCreatedTime,
} from './meta';

const read = (name: string) => parseCsv(decodeCsv(metaFixture(name)), INQUIRY_IMPORT_MAX_ROWS);
const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof CsvError ? e.code : 'other';
  }
  return null;
};

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, commas and newlines inside a cell, CRLF and LF', () => {
    const rows = parseCsv('a,b\r\n"x, ""y""","line1\nline2"\n3,4', 10);
    expect(rows).toEqual([
      ['a', 'b'],
      ['x, "y"', 'line1\nline2'],
      ['3', '4'],
    ]);
  });

  it('drops a BOM and skips blank lines and rows of empty cells', () => {
    expect(parseCsv('\uFEFFa,b\n\n,\n1,2\n', 10)).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('detects tab and semicolon delimiters, and a sep= line', () => {
    expect(parseCsv('a\tb\n1\t2', 10)[1]).toEqual(['1', '2']);
    expect(parseCsv('a;b\n1;2', 10)[1]).toEqual(['1', '2']);
    expect(parseCsv('sep=;\na;b\n1;2', 10)).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    // Commas inside quotes do not decide the delimiter.
    expect(parseCsv('"a,b,c";d\n1;2', 10)[0]).toEqual(['a,b,c', 'd']);
  });

  it('allows exactly maxRows lead rows and refuses one more', () => {
    const body = (n: number) => 'name,phone\n' + Array.from({ length: n }, () => 'a,b').join('\n');
    expect(parseCsv(body(5), 5)).toHaveLength(6);
    expect(codeOf(() => parseCsv(body(6), 5))).toBe('csv_too_large');
  });

  it('refuses an unclosed quote and an empty file', () => {
    expect(codeOf(() => parseCsv('a,b\n"open,1', 10))).toBe('csv_malformed');
    expect(codeOf(() => parseCsv('\n\n', 10))).toBe('csv_malformed');
  });
});

describe('decodeCsv', () => {
  it('reads UTF-8 with a BOM and UTF-16 in both byte orders', () => {
    expect(decodeCsv(Buffer.from('\uFEFFa,b', 'utf8'))).toBe('a,b');
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b', 'utf16le')]);
    expect(decodeCsv(le)).toBe('a,b');
    const be = Buffer.from('a,b', 'utf16le').swap16();
    expect(decodeCsv(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toBe('a,b');
  });

  it('refuses a zip (an xlsx), a pdf and binary data as not_csv', () => {
    expect(codeOf(() => decodeCsv(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2])))).toBe('not_csv');
    expect(codeOf(() => decodeCsv(Buffer.from('%PDF-1.7 a,b')))).toBe('not_csv');
    expect(codeOf(() => decodeCsv(Buffer.from([0x61, 0x2c, 0x00, 0x62])))).toBe('not_csv');
  });
});

describe('normaliseIndianMobile', () => {
  it.each([
    ['p:+919876543210', '+919876543210'],
    ['P:+91 98765 43210', '+919876543210'],
    ['+91-98765-43210', '+919876543210'],
    ['919876543210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['9876543210', '+919876543210'],
    ['00919876543210', '+919876543210'],
    ['(98765) 43210', '+919876543210'],
  ])('reads %s', (raw, want) => expect(normaliseIndianMobile(raw)).toBe(want));

  it.each([
    '+14155550100',
    '+4420 7946 0958',
    '5876543210', // does not start 6-9
    '98765432', // too short
    '98765432100', // 11 digits not starting 0
    '+9198765432', // too short
    '+919876543210123',
    '9.8765E+09',
    'phone',
    '',
    '=9876543210',
    '+91 98765 4321a',
  ])('rejects %j', (raw) => expect(normaliseIndianMobile(raw)).toBeNull());
});

describe('small helpers', () => {
  it('normalises headers, ids, times and campaign keys', () => {
    expect(normaliseHeader('\uFEFF Full Name ')).toBe('full_name');
    expect(normaliseHeader('E-mail')).toBe('e_mail');
    expect(cleanLeadId('l:123')).toBe('123');
    expect(cleanLeadId('=1+1')).toBeNull();
    expect(cleanLeadId('-5')).toBeNull();
    expect(cleanLeadId('x'.repeat(65))).toBeNull();
    expect(parseCreatedTime('2026-12-10T09:15:30+0530')?.toISOString()).toBe(
      '2026-12-10T03:45:30.000Z',
    );
    expect(parseCreatedTime('2026-12-10T03:45:30+00:00')?.toISOString()).toBe(
      '2026-12-10T03:45:30.000Z',
    );
    expect(parseCreatedTime('2026-12-10 09:15:30')?.toISOString()).toBe('2026-12-10T03:45:30.000Z');
    expect(parseCreatedTime('12/12/2026 3:00 PM')).toBeNull();
    expect(parseCreatedTime('2026-13-45T00:00:00Z')).toBeNull();
    expect(campaignKeyOf('  New   Year  Transformation ')).toBe('new year transformation');
    expect(campaignKeyOf('NEW YEAR TRANSFORMATION')).toBe(campaignKeyOf('new year transformation'));
  });

  it('neutralises formulas, control characters and spaces', () => {
    expect(neutralise('=HYPERLINK("x")')).toBe('HYPERLINK("x")');
    expect(neutralise('+Priya')).toBe('Priya');
    expect(neutralise('-2+3')).toBe('2+3');
    expect(neutralise('@SUM(A1)')).toBe('SUM(A1)');
    expect(neutralise('  =+-@ \t=x')).toBe('x');
    expect(neutralise('Ana\u0000nya\r\n Rao')).toBe('Ana nya Rao');
    expect(neutralise('=')).toBe('');
  });
});

describe('mapMetaRows: one fixture per Meta export variant', () => {
  it('Ads Manager export (snake_case, BOM, CRLF, p: phones, l: ids)', () => {
    const m = mapMetaRows(read('ads-manager-snake.csv'));
    expect(m.missingColumns).toEqual([]);
    expect(m.total).toBe(7);
    expect(
      m.leads.map((l) => [l.row, l.name, l.phone, l.email, l.campaign, l.externalLeadId]),
    ).toEqual([
      [
        2,
        'Ananya Rao',
        '+919000500001',
        'ananya@example.test',
        'New Year Transformation',
        '100000000000001',
      ],
      [
        3,
        'Rao, Karan',
        '+919000500002',
        'karan@example.test',
        'New Year Transformation',
        '100000000000002',
      ],
      [8, 'Meera Shah', '+919000500008', null, 'Pilates Launch', '100000000000007'],
    ]);
    expect(m.invalid).toEqual([
      { row: 4, reason: 'bad_phone' },
      { row: 5, reason: 'no_name' },
      { row: 6, reason: 'bad_email' },
      { row: 7, reason: 'duplicate_in_file' },
    ]);
    expect(m.leads[0]!.createdTime?.toISOString()).toBe('2026-12-10T03:45:30.000Z');
  });

  it('Leads Center export (Title Case headers, loose phones and dates)', () => {
    const m = mapMetaRows(read('leads-center-title.csv'));
    expect(m.missingColumns).toEqual([]);
    expect(m.invalid).toEqual([]);
    expect(m.leads.map((l) => [l.name, l.phone, l.externalLeadId])).toEqual([
      ['Diya Menon', '+919000500011', '200000000000001'],
      ['Rohan Das', '+919000500012', '200000000000002'],
      ['Ishaan Verma', '+919000500013', '200000000000003'],
    ]);
    expect(m.leads[0]!.createdTime?.toISOString()).toBe('2026-12-12T09:00:00.000Z');
    expect(m.leads[1]!.createdTime).toBeNull(); // 12/12/2026 3:00 PM is not a format we guess at
  });

  it('UTF-16 tab-separated export', () => {
    const m = mapMetaRows(read('utf16-tab.csv'));
    expect(m.invalid).toEqual([]);
    expect(m.leads.map((l) => [l.name, l.phone, l.campaign])).toEqual([
      ['Aditya Rao', '+919000500021', 'New Year Transformation'],
      ['Nisha Rao', '+919000500022', 'New Year Transformation'],
      ['Tara Rao', '+919000500023', 'Pilates Launch'],
    ]);
  });

  it('Excel semicolon export (sep= line, first and last name, Mobile and E-mail headers)', () => {
    const m = mapMetaRows(read('semicolon-first-last.csv'));
    expect(m.missingColumns).toEqual([]);
    expect(m.invalid).toEqual([]);
    expect(m.leads.map((l) => [l.name, l.phone, l.email, l.campaign, l.externalLeadId])).toEqual([
      ['Aditi Kapoor', '+919000500031', null, 'New Year Transformation', null],
      ['Bhavna Shah', '+919000500032', 'bhavna@example.test', 'New Year Transformation', null],
      ['Chirag', '+919000500033', null, null, null],
    ]);
  });

  it('reports a missing phone column and imports nothing', () => {
    const m = mapMetaRows(read('missing-phone.csv'));
    expect(m.missingColumns).toEqual(['phone']);
    expect(m.leads).toEqual([]);
    expect(m.total).toBe(1);
    expect(mapMetaRows([['email'], ['a@b.co']]).missingColumns).toEqual(['name', 'phone']);
  });

  it('all four variants map to leads with a +91 phone and no formula characters', () => {
    for (const file of META_VARIANTS) {
      const { leads } = mapMetaRows(read(file));
      expect(leads.length, file).toBeGreaterThan(0);
      for (const l of leads) {
        expect(l.phone).toMatch(/^\+91[6-9]\d{9}$/);
        expect(l.name).not.toMatch(/^[=+\-@]/);
      }
    }
  });

  it('strips formulas from names and campaigns and drops a formula id', () => {
    const m = mapMetaRows(read('formulas.csv'));
    expect(m.invalid).toEqual([]);
    expect(m.leads.map((l) => [l.name, l.campaign, l.externalLeadId])).toEqual([
      ["cmd|' /C calc'!A0", 'HYPERLINK("http://evil.test")', '400000000000001'],
      ['Priya Mehta', 'SUM(1+1)', '400000000000002'],
      ['Karan Joshi', '2+3', '400000000000003'],
      ['Tara', 'SUM(A1)', '400000000000004'],
      ['Safe Name', 'Safe Campaign', null],
    ]);
    for (const l of m.leads) {
      expect(l.name).not.toMatch(/^[=+\-@]/);
      expect(l.campaign).not.toMatch(/^[=+\-@]/);
    }
  });

  it('truncates a long name and campaign instead of losing the lead', () => {
    const m = mapMetaRows([
      ['full_name', 'phone_number', 'campaign_name'],
      ['N'.repeat(100), '9000500099', 'C'.repeat(100)],
    ]);
    expect(m.leads[0]!.name).toHaveLength(60);
    expect(m.leads[0]!.campaign).toHaveLength(60);
  });

  it('flags the same mobile twice even with different ids, and a lead id twice', () => {
    const m = mapMetaRows([
      ['id', 'full_name', 'phone_number'],
      ['1', 'A', '9000500098'],
      ['2', 'B', '+91 90005 00098'],
      ['1', 'C', '9000500097'],
      ['3', 'D', '9000500096'],
    ]);
    expect(m.leads.map((l) => l.row)).toEqual([2, 5]);
    expect(m.invalid).toEqual([
      { row: 3, reason: 'duplicate_in_file' },
      { row: 4, reason: 'duplicate_in_file' },
    ]);
  });

  it('never puts cell text in a reason or a missing column', () => {
    const m = mapMetaRows(read('ads-manager-snake.csv'));
    expect(JSON.stringify({ i: m.invalid, c: m.missingColumns })).not.toMatch(
      /Ananya|Rao|9000500|example/,
    );
  });
});
