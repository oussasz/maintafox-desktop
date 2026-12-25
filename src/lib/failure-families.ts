/**
 * Failure modes are one flat list; the family a mode belongs to is its code prefix (Rust
 * `wo::failure_catalogue`). The delivered equipment classes each have one family.
 */
const FAMILY_OF_CLASS: Record<string, string> = {
  PUMP: "POMPE_",
  MOTOR: "MOTEUR_",
  VALVE: "VANNE_",
  HEAT_EXCHANGER: "ECHANGEUR_",
  COMPRESSOR: "COMPRESSEUR_",
  CONVEYOR: "CONVOYEUR_",
  INSTRUMENTATION: "INSTRUMENT_",
};

/** Families delivered for parts and utilities that are not one of those classes. */
const OTHER_FAMILIES = ["REDUCTEUR_", "VENTILATEUR_", "ARMOIRE_", "CHAUDIERE_", "FRIGO_"];

const FAMILIES = [...Object.values(FAMILY_OF_CLASS), ...OTHER_FAMILIES];

/**
 * Whether a failure mode is offered first for a machine of this class: its own family's modes and
 * the general ones. A class with no family of its own keeps the whole list.
 */
export function failureModeFitsClass(code: string, classCode: string | null | undefined): boolean {
  const own = classCode ? FAMILY_OF_CLASS[classCode] : undefined;
  return !own || code.startsWith(own) || !FAMILIES.some((family) => code.startsWith(family));
}
