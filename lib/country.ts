// Shared country detection & cricket affinity helpers (safe in both client and server bundles).

export interface CountryOption {
  code: string;
  name: string;
  flag: string;
  keywords: string[];
}

export const COUNTRY_OPTIONS: readonly CountryOption[] = [
  { code: 'IN', name: 'India', flag: '🇮🇳', keywords: ['india', 'ind', 'ipl', 'bcci', 'ranji', 'wpl', 'mumbai', 'chennai', 'bangalore', 'bengaluru', 'delhi', 'kolkata', 'hyderabad', 'punjab', 'rajasthan', 'gujarat', 'lucknow', 'saurashtra', 'vidarbha', 'karnataka', 'tamil nadu', 'maharashtra', 'syed mushtaq', 'vijay hazare', 'duleep', 'irani', 'virat', 'rohit', 'bumrah', 'gill', 'jaiswal', 'pant', 'hardik'] },
  { code: 'AU', name: 'Australia', flag: '🇦🇺', keywords: ['australia', 'aus', 'bbl', 'wbbl', 'big bash', 'sheffield', 'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'hobart', 'cummins', 'starc', 'head', 'smith', 'labuschagne', 'lyon', 'marsh'] },
  { code: 'GB', name: 'England', flag: '🇬🇧', keywords: ['england', 'eng', 'county', 'hundred', 'ecb', 'vitality', 'surrey', 'yorkshire', 'lancashire', 'root', 'stokes', 'buttler', 'brook', 'archer', 'anderson', 'lords', 'edgbaston'] },
  { code: 'PK', name: 'Pakistan', flag: '🇵🇰', keywords: ['pakistan', 'pak', 'psl', 'pcb', 'lahore', 'karachi', 'islamabad', 'peshawar', 'multan', 'quetta', 'babar', 'shaheen', 'rizwan', 'naseem'] },
  { code: 'NZ', name: 'New Zealand', flag: '🇳🇿', keywords: ['new zealand', 'nz', 'blackcaps', 'super smash', 'auckland', 'wellington', 'canterbury', 'otago', 'williamson', 'ravindra', 'santner', 'boult'] },
  { code: 'ZA', name: 'South Africa', flag: '🇿🇦', keywords: ['south africa', 'rsa', 'sa20', 'proteas', 'csa', 'cape town', 'pretoria', 'durban', 'johannesburg', 'rabada', 'bavuma', 'klaasen', 'markram'] },
  { code: 'LK', name: 'Sri Lanka', flag: '🇱🇰', keywords: ['sri lanka', 'sl', 'lpl', 'colombo', 'kandy', 'galle', 'hasaranga', 'mendis', 'nissanka'] },
  { code: 'BD', name: 'Bangladesh', flag: '🇧🇩', keywords: ['bangladesh', 'ban', 'bpl', 'dhaka', 'sylhet', 'chattogram', 'shakib', 'litton', 'miraz', 'taskin'] },
  { code: 'WI', name: 'West Indies', flag: '🌴', keywords: ['west indies', 'wi', 'windies', 'cpl', 'barbados', 'trinidad', 'jamaica', 'guyana', 'pooran', 'hope', 'russell', 'holder'] },
  { code: 'AF', name: 'Afghanistan', flag: '🇦🇫', keywords: ['afghanistan', 'afg', 'kabul', 'rashid', 'nabi', 'gurbaz', 'farooqi'] },
];

const BY_CODE = new Map<string, CountryOption>(COUNTRY_OPTIONS.map((c) => [c.code, c]));

export function normalizeCountryCode(raw: string | null | undefined): string {
  if (!raw) return 'ZZ';
  const clean = raw.trim().toUpperCase().slice(0, 2);
  if (clean === 'UK') return 'GB';
  if (/^[A-Z]{2}$/.test(clean) && clean !== 'XX' && clean !== 'T1') return clean;
  return 'ZZ';
}

export function getCountryMeta(code: string | null | undefined): { code: string; name: string; flag: string } {
  const norm = normalizeCountryCode(code);
  const found = BY_CODE.get(norm);
  if (found) return { code: found.code, name: found.name, flag: found.flag };
  if (norm === 'ZZ') return { code: 'ZZ', name: 'Global', flag: '🌍' };
  return { code: norm, name: norm, flag: '🌐' };
}

/** Scores how relevant a match title or news headline is to a country code (0 = no match). */
export function countryAffinityScore(text: string, countryCode: string | null | undefined): number {
  const norm = normalizeCountryCode(countryCode);
  const meta = BY_CODE.get(norm);
  if (!meta) return 0;
  const lower = text.toLowerCase();
  let score = 0;
  for (const kw of meta.keywords) {
    if (kw.length <= 3) {
      if (new RegExp(`\\b${kw}\\b`, 'i').test(lower)) score += 3;
    } else if (lower.includes(kw)) {
      score += 4;
    }
  }
  return score;
}

/** Extracts a 2-letter region code from an Accept-Language header or navigator.language. */
export function parseLocaleCountry(lang: string | null | undefined): string {
  if (!lang) return 'ZZ';
  const first = lang.split(',')[0]?.trim().split(';')[0]?.trim() ?? '';
  const parts = first.split(/[-_]/);
  if (parts.length >= 2) {
    const region = normalizeCountryCode(parts[1]);
    if (region !== 'ZZ') return region;
  }
  return 'ZZ';
}
