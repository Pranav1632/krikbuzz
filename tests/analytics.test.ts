import { describe, expect, it } from 'vitest';
import { countryAffinityScore, getCountryMeta, normalizeCountryCode, parseLocaleCountry } from '@/lib/country';
import { detectRequestCountry } from '@/server/services/analyticsService';

describe('country detection and affinity personalization', () => {
  it('normalizes country codes and falls back to Global (ZZ)', () => {
    expect(normalizeCountryCode('in')).toBe('IN');
    expect(normalizeCountryCode('UK')).toBe('GB');
    expect(normalizeCountryCode('xx')).toBe('ZZ');
    expect(normalizeCountryCode('')).toBe('ZZ');
    expect(getCountryMeta('IN').name).toBe('India');
    expect(getCountryMeta('ZZ').name).toBe('Global');
  });

  it('extracts region code from Accept-Language / navigator.language', () => {
    expect(parseLocaleCountry('en-IN,en;q=0.9')).toBe('IN');
    expect(parseLocaleCountry('en-AU')).toBe('AU');
    expect(parseLocaleCountry('en')).toBe('ZZ');
  });

  it('ranks country-relevant matches and news higher', () => {
    expect(countryAffinityScore('India vs Australia, 3rd T20I', 'IN')).toBeGreaterThan(
      countryAffinityScore('Zimbabwe vs Ireland, 1st ODI', 'IN'),
    );
    expect(countryAffinityScore('IPL 2026: Mumbai vs Chennai preview', 'IN')).toBeGreaterThan(0);
    expect(countryAffinityScore('BBL: Sydney Sixers vs Perth Scorchers', 'AU')).toBeGreaterThan(0);
  });

  it('detects request country preferring body > cookie > geo header > Accept-Language', () => {
    const req1 = new Request('http://localhost/', {
      headers: {
        cookie: 'kb_country=AU',
        'cf-ipcountry': 'GB',
        'accept-language': 'en-IN',
      },
    });
    expect(detectRequestCountry(req1, 'PK')).toBe('PK');
    expect(detectRequestCountry(req1)).toBe('AU');

    const req2 = new Request('http://localhost/', {
      headers: {
        'cf-ipcountry': 'GB',
        'accept-language': 'en-IN',
      },
    });
    expect(detectRequestCountry(req2)).toBe('GB');

    const req3 = new Request('http://localhost/', {
      headers: { 'accept-language': 'en-IN,en;q=0.9' },
    });
    expect(detectRequestCountry(req3)).toBe('IN');
  });
});
