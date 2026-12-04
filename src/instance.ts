// ── instance ─────────────────────────────────────────────────────────────
//
// The container a tree of processes lives in.  One is made by the first spawn and set active, so an
// application that never thinks about instances still has one.  A test builds its own and sets it, so
// that every case starts from an empty container rather than from the names the last case left.

/** The container a tree of processes lives in.  The registry of names goes here next. */
export interface PosipakiInstance {}

let active: PosipakiInstance | null = null;

export function createPosipaki(): PosipakiInstance {
  return {};
}

/** Puts an instance in place for what starts next.  Null says nothing is active. */
export function setActivePosipaki(instance: PosipakiInstance | null): void {
  active = instance;
}

/** The instance a spawn starts in: the active one, made here the first time anything asks. */
export function activePosipaki(): PosipakiInstance {
  active ??= createPosipaki();
  return active;
}
