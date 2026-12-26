// Phone numbers are stored in international form (+442079460000). Mirrored in src/lib/phone.ts: keep the two in step.
// The "max" rules tell apart countries that share a calling code (GB/GG, US/CA) and check mobile ranges too.
import { getCountries, getCountryCallingCode, getExampleNumber, parsePhoneNumberFromString, validatePhoneNumberLength, type CountryCode } from "libphonenumber-js/max";
import examples from "libphonenumber-js/examples.mobile.json";
import { COUNTRY_NAMES } from "./countries";

export type { CountryCode };

// Hermes has no Intl.DisplayNames, so the names are written out in countries.ts
export const COUNTRIES = getCountries()
  .map((code) => ({ code, name: COUNTRY_NAMES[code] ?? code, dial: `+${getCountryCallingCode(code)}` }))
  .sort((a, b) => a.name.localeCompare(b.name));

const DEFAULT_COUNTRY: CountryCode = "US";

// An example number in the country's usual spacing, without its code: "201 555 0123" for the US
export function phonePattern(country: CountryCode | ""): string {
  const p = country && getExampleNumber(country, examples);
  return p ? p.formatInternational().replace(`+${p.countryCallingCode}`, "").trim() : "Phone number";
}

// A stored number as the two parts of the field. One saved without a country code is taken as a US number.
export function splitPhone(value: string): { country: CountryCode | ""; text: string } {
  if (!value.trim().startsWith("+")) return { country: DEFAULT_COUNTRY, text: value.trim() };
  const p = parsePhoneNumberFromString(value);
  // Toll-free numbers and the like belong to no single country: any country with the same code will do
  const country = p?.country ?? p?.getPossibleCountries()[0];
  if (!p || !country) return { country: "", text: value };
  return { country, text: p.formatInternational().replace(`+${p.countryCallingCode}`, "").trim() };
}

// The two parts as one number. A local leading 0 is dropped (020 7946 0000 in the UK is +442079460000).
export function joinPhone(country: CountryCode | "", text: string): string {
  const digits = text.replace(/\D/g, "");
  if (!digits) return "";
  const p = parsePhoneNumberFromString(text, country || undefined);
  if (p) return p.number;
  if (text.trim().startsWith("+")) return `+${digits}`;
  return country ? `+${getCountryCallingCode(country)}${digits}` : digits;
}

// A stored number with its country code, so what is saved matches what the field shows
export const withCode = (value: string) => (value.trim().startsWith("+") ? value : joinPhone(DEFAULT_COUNTRY, value));

// Why a number can't be saved, or "" when it is fine (or empty: a phone number is optional)
export function phoneError(value: string): string {
  if (!value.trim()) return "";
  if (!value.trim().startsWith("+")) return "Choose the country code for the phone number.";
  const length = validatePhoneNumberLength(value);
  if (length === "INVALID_COUNTRY") return "The phone number's country code isn't valid.";
  if (length === "TOO_SHORT") return "The phone number is too short for its country code.";
  if (length === "TOO_LONG") return "The phone number is too long for its country code.";
  return parsePhoneNumberFromString(value)?.isValid() ? "" : "The phone number isn't valid for its country code. Check the digits.";
}

// +442079460000 as +44 20 7946 0000; anything that can't be read is shown as it was saved
export const formatPhone = (value: string) => parsePhoneNumberFromString(value)?.formatInternational() ?? value;
