/**
 * What each person has already seen of the guidance (welcome, first steps, tours), kept on this
 * computer like the other display preferences: nothing of it is plant data, nothing is synced.
 * Whether the plant is new is not kept here: the engine answers it (`get_first_steps`).
 */
const STORAGE_KEY = "maintafox.guidance";

export type TourStatus = "paused" | "skipped" | "done";

export interface TourMemory {
  status: TourStatus;
  /** Id of the stop where the person left, to go on from there (stops can change between versions). */
  stop: string | null;
}

export type StepsPlace = "auto" | "shown" | "hidden";

export interface PersonGuidance {
  /** The welcome was shown (once, whatever the answer was). */
  welcomed: boolean;
  /** The first steps on the home page: `auto` until they were shown or put away. */
  steps: StepsPlace;
  /** "Je travaille seul": the person's own file counts as the technician. */
  alone: boolean;
  tours: Record<string, TourMemory>;
}

interface GuidanceFile {
  people: Record<string, PersonGuidance>;
}

export const EMPTY_PERSON: PersonGuidance = {
  welcomed: false,
  steps: "auto",
  alone: false,
  tours: {},
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function readTour(v: unknown): TourMemory | null {
  if (!isObject(v)) return null;
  const status = v["status"];
  if (status !== "paused" && status !== "skipped" && status !== "done") return null;
  return { status, stop: typeof v["stop"] === "string" ? v["stop"] : null };
}

function readPersonGuidance(v: unknown): PersonGuidance {
  if (!isObject(v)) return EMPTY_PERSON;
  const tours: Record<string, TourMemory> = {};
  if (isObject(v["tours"])) {
    for (const [id, raw] of Object.entries(v["tours"])) {
      const tour = readTour(raw);
      if (tour) tours[id] = tour;
    }
  }
  const steps = v["steps"];
  return {
    welcomed: v["welcomed"] === true,
    steps: steps === "shown" || steps === "hidden" ? steps : "auto",
    alone: v["alone"] === true,
    tours,
  };
}

/** Only until the window closes, when the storage refuses to keep anything. */
let fallback: GuidanceFile | null = null;

function writeFile(file: GuidanceFile): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(file));
    fallback = null;
  } catch {
    // Not kept after this window: `fallback` still holds it, so nothing opens twice in it.
    fallback = file;
  }
}

function readFile(): GuidanceFile {
  // This window could not write: what it holds is newer than what the storage says.
  if (fallback) return fallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (isObject(parsed) && isObject(parsed["people"])) {
      const people: Record<string, PersonGuidance> = {};
      for (const [key, value] of Object.entries(parsed["people"])) {
        people[key] = readPersonGuidance(value);
      }
      return { people };
    }
  } catch {
    // Unreadable: starts again. At worst a new plant is welcomed a second time.
  }
  return { people: {} };
}

/** One person of one plant on this computer. */
export function guidancePersonKey(tenantId: string | null, userId: number): string {
  return `${tenantId ?? "local"}:${userId}`;
}

export function readPerson(key: string): PersonGuidance {
  return readFile().people[key] ?? EMPTY_PERSON;
}

export function writePerson(
  key: string,
  change: (previous: PersonGuidance) => PersonGuidance,
): PersonGuidance {
  const file = readFile();
  const next = change(file.people[key] ?? EMPTY_PERSON);
  writeFile({ ...file, people: { ...file.people, [key]: next } });
  return next;
}

/** Tests only. */
export function resetGuidanceMemoryForTests(): void {
  fallback = null;
  window.localStorage.removeItem(STORAGE_KEY);
}
