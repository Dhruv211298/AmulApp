// ---------------------------------------------------------------------------
// Shared vehicle number-plate helpers — used by BOTH the Vehicle In and
// Vehicle Master screens so the whole app agrees on what a valid plate is.
//
// Validation is kept identical to the DIL Entry rule, which validates the
// SPACE-STRIPPED value:
//   /^(?:[A-Z]{2}[0-9]{2}[A-HJ-NP-Z]{1,2}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-HJ-NP-Z]{1,2})$/
// These screens display the SPACED canonical form ("XX 00 XX 0000"), so input
// is compacted for validation and the spaces are re-inserted for display.
//   STANDARD : 2 letters | 2 digits | 1-2 series letters (no I/O) | 4 digits
//   BH-SERIES: 2 digits  | "BH"     | 4 digits | 1-2 series letters (no I/O)
// ---------------------------------------------------------------------------
export const PLATE_RE_STANDARD = /^([A-Z]{2})([0-9]{2})([A-HJ-NP-Z]{1,2})([0-9]{4})$/;
export const PLATE_RE_BH = /^([0-9]{2})(BH)([0-9]{4})([A-HJ-NP-Z]{1,2})$/;
export const PLATE_ERROR = 'Required format: XX 00 XX 0000 (e.g. GJ 07 AB 1234)';

// Strip everything but A-Z/0-9 and upper-case -> the DIL "no-space" form.
export const toCompactPlate = raw =>
  String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Valid if the compact form matches the DIL rule (accepts the plate typed with
// spaces, hyphens, or run together — same as DIL, which has no spaces).
export const isValidPlate = raw => {
  const c = toCompactPlate(raw);
  return PLATE_RE_STANDARD.test(c) || PLATE_RE_BH.test(c);
};

// Canonical display value: the spaced form "XX 00 XX 0000". Falls back to a
// trimmed/upper-cased value if the input isn't a recognised plate shape.
export const normalizePlate = raw => {
  const c = toCompactPlate(raw);
  let m = c.match(PLATE_RE_STANDARD);
  if (m) return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  m = c.match(PLATE_RE_BH);
  if (m) return `${m[1]} ${m[2]} ${m[3]} ${m[4]}`;
  return String(raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
};

// Noise words printed on Indian plates that are never part of the number.
const VEHICLE_OCR_NOISE = ['IND', 'INDIA'];

// parseVehicleFromOcr() — pull a valid registration number out of an ML Kit
// text-recognition result (same logic as DIL Entry). A plate is often split
// across lines ("GJ01" / "AB" / "1234"), so each line is compacted and we test
// single lines AND joins of adjacent lines; the longest valid hit wins.
export const parseVehicleFromOcr = result => {
  if (!result) return '';
  const raw = [];
  const blocks = result.blocks || [];
  blocks.forEach(b =>
    (b.lines || []).forEach(l => {
      const c = String(l.text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c && VEHICLE_OCR_NOISE.indexOf(c) === -1) raw.push(c);
    }),
  );
  if (raw.length === 0 && result.text) {
    String(result.text).split(/\s+/).forEach(w => {
      const c = w.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c && VEHICLE_OCR_NOISE.indexOf(c) === -1) raw.push(c);
    });
  }
  const cand = [];
  for (let i = 0; i < raw.length; i++) {
    let joined = '';
    for (let j = i; j < raw.length && j < i + 4; j++) {
      joined += raw[j];
      cand.push(joined);
    }
  }
  cand.push(raw.join(''));
  const hits = cand.filter(c => isValidPlate(c));
  if (hits.length === 0) return '';
  hits.sort((a, b) => b.length - a.length);
  return hits[0];
};
