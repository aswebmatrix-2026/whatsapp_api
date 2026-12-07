/**
 * Phone numbers are stored as digits only, in international format WITHOUT "+":
 *   phoneNumber "919876543210", countryCode "91".
 * This is the format the WhatsApp Cloud API expects, and it is the unique key for a contact.
 */
export function normalizeCountryCode(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.replace(/^0+/, "");
}

/**
 * @param {string} raw          "+91 98765-43210", "9876543210", "919876543210" (with "+")
 * @param {string} countryCode  "91" or "+91"
 * @param {{international?: boolean}} options  set international when `raw` already starts with the country code
 * @returns {{ phoneNumber: string, countryCode: string }}
 * @throws Error with a user-friendly message when the number is invalid
 */
export function normalizePhone(raw, countryCode, { international = false } = {}) {
  const input = String(raw ?? "").trim();
  if (!input) throw new Error("Phone number is required");

  const cc = normalizeCountryCode(countryCode);
  if (!/^[1-9]\d{0,3}$/.test(cc)) throw new Error("Country code must be 1 to 4 digits, e.g. 91");

  // `international: true` means the digits already include the country code (numbers read from the database or WhatsApp).
  const hasInternationalPrefix = international || input.startsWith("+") || input.startsWith("00");
  let digits = input.replace(/\D/g, "");
  if (input.startsWith("00")) digits = digits.slice(2);

  const phoneNumber = hasInternationalPrefix ? digits : cc + digits.replace(/^0+/, "");

  if (!phoneNumber.startsWith(cc)) throw new Error("Phone number does not match the country code");
  if (!/^[1-9]\d{7,14}$/.test(phoneNumber)) throw new Error("Phone number must be 8 to 15 digits including the country code");

  return { phoneNumber, countryCode: cc };
}

export const PHONE_REGEX = /^[1-9]\d{7,14}$/;
export const COUNTRY_CODE_REGEX = /^[1-9]\d{0,3}$/;

// ---------------------------------------------------------------------------
// Smart normalisation used for imports and the contact form.
// ---------------------------------------------------------------------------

/** Country calling codes accepted when a number starts with "+" and no code was given. */
const KNOWN_COUNTRY_CODES = new Set([
  "1", "7", "20", "27", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49", "51", "52", "53", "54", "55", "56", "57", "58",
  "60", "61", "62", "63", "64", "65", "66", "81", "82", "84", "86", "90", "91", "92", "93", "94", "95", "98",
  "212", "213", "216", "218", "220", "233", "234", "251", "254", "255", "256", "260", "263", "351", "352", "353", "354", "358", "370", "371", "372", "380", "420", "421",
  "852", "853", "855", "880", "886", "960", "961", "962", "963", "964", "965", "966", "967", "968", "971", "972", "973", "974", "975", "976", "977",
]);

/** Countries where we know the exact national number format, so typos are caught at import time. */
const NATIONAL_RULES = {
  "91": { length: 10, pattern: /^[6-9]\d{9}$/, message: "Indian mobile numbers have 10 digits and start with 6, 7, 8 or 9" },
};

function detectCountryCode(digits) {
  for (const length of [3, 2, 1]) {
    const candidate = digits.slice(0, length);
    if (KNOWN_COUNTRY_CODES.has(candidate)) return candidate;
  }
  return null;
}

/**
 * Cleans one phone value from a form or a spreadsheet.
 * @param {string|number} raw
 * @param {string} countryCode            country code to use when the number has none
 * @param {{explicitCountryCode?: boolean}} options  true when `countryCode` was typed by the user for this number
 * @returns {{ phoneNumber: string, countryCode: string }}
 * @throws Error with a user-friendly message
 */
export function normalizePhoneSmart(raw, countryCode, { explicitCountryCode = false } = {}) {
  let input = String(raw ?? "").trim();
  if (!input) throw new Error("Phone number is required");

  // Spreadsheets turn long numbers into 9.18765E+11 and silently drop digits. Refuse instead of guessing.
  if (/^\d+(\.\d+)?[eE][+-]?\d+$/.test(input)) {
    throw new Error("Number was converted to scientific notation by the spreadsheet. Format the column as Text and re-export");
  }
  input = input.replace(/^(\d+)\.0+$/, "$1"); // "9876543210.0" from numeric cells

  const prefixed = input.startsWith("+") || input.startsWith("00");
  let digits = input.replace(/\D/g, "");
  if (input.startsWith("00")) digits = digits.slice(2);
  if (!digits) throw new Error("Phone number has no digits");
  if (/[a-zA-Z]/.test(input.replace(/^\+/, "").replace(/\b(ext|x)\b.*$/i, ""))) throw new Error("Phone number must contain only digits");

  const defaultCc = normalizeCountryCode(countryCode);
  let cc;
  let phoneNumber;

  if (prefixed) {
    cc = detectCountryCode(digits);
    if (!cc) throw new Error("Unknown country code. Check the number");
    if (explicitCountryCode && defaultCc && cc !== defaultCc) throw new Error("Phone number does not match the country code");
    phoneNumber = digits;
  } else {
    if (!/^[1-9]\d{0,3}$/.test(defaultCc)) throw new Error("Country code must be 1 to 4 digits, e.g. 91");
    cc = defaultCc;
    const rule = NATIONAL_RULES[cc];
    // "919876543210" without "+": the country code is already there.
    if (rule && digits.length === cc.length + rule.length && digits.startsWith(cc)) phoneNumber = digits;
    else phoneNumber = cc + digits.replace(/^0+/, "");
  }

  const national = phoneNumber.slice(cc.length);
  const rule = NATIONAL_RULES[cc];
  if (rule && !rule.pattern.test(national)) throw new Error(rule.message);
  if (!PHONE_REGEX.test(phoneNumber)) throw new Error("Phone number must be 8 to 15 digits including the country code");

  return { phoneNumber, countryCode: cc };
}
