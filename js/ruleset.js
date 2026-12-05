// The ruleset's numbers: one place, named for what they are. Pure data; no DOM, no network. The engine imports these
// instead of writing numbers inline, so a different ruleset changes this file, not the engine.

/** A roll whose total modifier is capped at plus or minus 1 (hit rolls and wound rolls): a "stat_pm1". */
export const clampPm1 = (m) => Math.max(-1, Math.min(1, Number(m) || 0));

export const RULESET = Object.freeze({
  phases: Object.freeze(["command", "movement", "shooting", "charge", "fight", "end"]),
  rounds: 5,                       // the battle ends after this many battle rounds
  engagementRange: 2,              // inches, horizontal, model to model
  pileIn: 3,                       // pile-in and consolidate move (inches)
  objectiveRange: 3,               // fallback reach from the marker edge (inches) when no terrain area holds the marker
  objectiveMarkerMm: 40,           // objective marker diameter
  critOn: 6,                       // unmodified roll that is a critical hit or wound
  coherency: Object.freeze({ range: 2, maxSpread: 8 }), // every model within range of another model of its unit; no two models more than maxSpread apart
  reserves: Object.freeze({ fromRound: 2, enemyDistance: 8, edgeBand: 6 }),   // arrival round, keep-out from enemies, and the band a walk-on stays wholly within (inches)
  disembark: 3,                    // a disembarking unit is set up wholly within this of its transport (inches)
  rerollCp: 1,                     // Command points a re-roll stratagem costs
  cpPerRoundCap: 3,                // Command points a side may gain in one battle round (the command phases' CP included)
  cpPerCommandPhase: 1,            // Command points each side gains at the start of every command phase (both players')
  tidyMax: 1,                      // the furthest an automatic tidy after a move may shift any one model (inches)
  chargeRange: 12,                 // targets a charge can be declared against (inches)
  // Limits after all modifiers. AP is held as penetration (AP -2 is 2), so "AP never worse than 0" is a minimum of 0.
  limits: Object.freeze({
    A: Object.freeze({ min: 1 }), S: Object.freeze({ min: 1 }), T: Object.freeze({ min: 1 }), D: Object.freeze({ min: 1 }), AP: Object.freeze({ min: 0 }),
    Ld: Object.freeze({ min: 5, max: 8 }), charge: Object.freeze({ max: 12 }), cpRise: 1,
  }),
});

/** Display names for the ruleset's mechanics when the content's vocabulary has none. */
export const LABELS = Object.freeze({
  shaken: "Shaken",                 // a unit that failed its nerve test
  nerveTest: "Nerve test",          // 2D6 against Leadership for a unit below half strength
  dropIn: "Drop in",                // arriving from reserves anywhere far enough from the enemy
  quickArrival: "Quick arrival",    // arriving from reserves at the end of the opponent's movement phase
  hardToHit: "Hard to hit",         // -1 to be hit by ranged attacks
  ignoreWounds: "Ignore wounds",    // a roll per wound lost; on the value or better it isn't lost
  rerollStratagem: "Re-roll stratagem", // spends command points to re-roll one roll
  cover: "Cover",                   // the target is in cover from the attacker: one worse to hit
});

/** The weapon and ability effects the engine resolves, with a neutral description of each. A content keyword maps
    to one of these ids (vocabulary.keywords); value kinds: "n" (a number or dice), "x+" (a roll), "kw x+". */
export const EFFECTS = Object.freeze({
  autoHit: () => "hits automatically",
  critAutoWound: () => "critical hits wound automatically",
  critMortals: () => "critical wounds become mortal wounds equal to its Damage",
  critExtraHits: (v) => "critical hits score " + v + " extra hit" + (v === "1" ? "" : "s"),
  critWoundsVs: (v) => "critical wounds on " + (v?.on ?? "?") + "+ against " + (v?.keyword ?? "the keyword"),
  woundReroll: () => "re-roll the wound roll",
  ignoreCover: () => "the target gets no benefit of cover",
  stationaryHit: () => "+1 to hit if it remained stationary",
  chargeWound: () => "+1 to wound on a turn it charged",
  halfRangeAttacks: (v) => "+" + v + " attacks at half range",
  halfRangeDamage: (v) => "+" + v + " damage at half range",
  perFiveAttacks: (v) => "+" + v + " attack per 5 models in the target",
  hazard: () => "risks wounding the bearer",
  indirect: () => "can fire at targets it can't see",
  precision: () => "can pick out characters",
  ignoreWounds: (v) => "ignores each wound lost on a " + v + "+",
  hardToHit: () => "-1 to be hit by ranged attacks",
  deathBlast: (v) => "may explode when destroyed (" + v + ")",
  snapShot: () => "hits only on an unmodified 6; no critical hits; no hit re-rolls",
});
