export type Hazard = 'gas_or_carbon_monoxide' | 'fire_or_collapse' | 'electrical' | 'flooding';

// Deterministic safety floor that runs on every caller turn, whatever the model says.
// It errs toward escalating: "no gas smell" still matches, which only costs an unneeded alert.
// shortcut: one fixed English list for every company, replace with the company emergency policy in Slice 2.
const HAZARD_PATTERNS: Array<[Hazard, RegExp]> = [
  ['gas_or_carbon_monoxide', /\b(smell(s|ing)? (of |like )?gas|gas (leak|smell|odou?r)|leaking gas|rotten eggs?|carbon monoxide|co (alarm|detector))\b/i],
  ['fire_or_collapse', /\b(fire|flames?|smoke|smoking|burning smell|smells? (like )?burning|(ceiling|roof|wall|floor) (collapsed|caved|caving|falling)|collaps(ed|ing))\b/i],
  ['electrical', /\b(spark(s|ing)?|arcing|live wires?|exposed wires?|electrocuted|(got|getting) (a )?shock(ed)?|outlet (is )?(melting|melted|smoking))\b/i],
  ['flooding', /\b(flood(ed|ing)?|burst pipe|pipe (burst|exploded)|water (is )?(everywhere|pouring|gushing)|sewage (backup|backing up))\b/i]
];

export function detectHazard(text: string): Hazard | undefined {
  return HAZARD_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];
}
