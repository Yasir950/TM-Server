// Customer reviews (supabase/migrations/*_reviews.sql): shared by the review form, /api/reviews and the home page

export type Review = {
  id: string;
  rating: number;
  name: string;
  company: string;
  company_size: string;
  country: string;
  description: string;
  approved_at: string | null;
  created_at: string;
};

// Cache tag of the published reviews the site shows (components/site/Reviews.tsx)
export const REVIEWS_TAG = "reviews";

export const COMPANY_SIZES = ["1–10", "11–50", "51–250", "251–1,000", "1,000+"];

// ISO 3166-1 alpha-2 codes; names come from Intl.DisplayNames so they stay correct without a hand-kept list
const CODES =
  "AF AL DZ AD AO AG AR AM AU AT AZ BS BH BD BB BY BE BZ BJ BT BO BA BW BR BN BG BF BI KH CM CA CV CF TD CL CN CO KM CG CD CR CI HR CU CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HK HU IS IN ID IR IQ IE IL IT JM JP JO KZ KE KI KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ MM NA NR NP NL NZ NI NE NG KP MK NO OM PK PW PS PA PG PY PE PH PL PT PR QA RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SB SO ZA KR SS ES LK SD SR SE CH SY TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VA VE VN YE ZM ZW".split(" ");

export function countryNames(): string[] {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  return CODES.map((c) => names.of(c) ?? c).sort((a, b) => a.localeCompare(b));
}
