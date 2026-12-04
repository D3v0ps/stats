// BAS standard names for accounts an export uses without a #KONTO line. Fortnox leaves out
// #KONTO for accounts that are no longer in the company's chart but still carry a balance
// (often the year-end and tax accounts), and the user cannot add it to the file.

const BAS_NAMES: Readonly<Record<number, string>> = {
  8810: "Förändring av periodiseringsfond",
  8811: "Avsättning till periodiseringsfond",
  8819: "Återföring från periodiseringsfond",
  8820: "Mottagna koncernbidrag",
  8830: "Lämnade koncernbidrag",
  8850: "Förändring av överavskrivningar",
  8860: "Förändring av ersättningsfond",
  8880: "Förändring av obeskattade intäkter",
  8890: "Övriga bokslutsdispositioner",
  8910: "Skatt som belastar årets resultat",
  8920: "Skatt på grund av ändrad beskattning",
  8930: "Restituerad skatt",
  8940: "Uppskjuten skatt",
  8980: "Övriga skatter",
  8990: "Resultat",
  8999: "Årets resultat",
};

/** The BAS name of an account, or null when it is not one of the names kept here. */
export function basAccountName(account: number): string | null {
  return BAS_NAMES[account] ?? null;
}
