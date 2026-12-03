# Terrain pieces: sight, cover and movement

## Intent

The board's terrain areas hold pieces: dense blocks and walls, and light ruins and rubble. Today only the areas do
anything. A line of sight passing right through an area is blocked, and a model touching an area or a light piece is in
cover. The pieces themselves neither block sight nor limit movement.

This change gives the pieces their own rules. Dense pieces block sight. Any piece can obscure a model, which gives it
cover. Some models can't move through dense pieces, and no model can end a move on a piece, except on its floors. The
player has marked, on a shared sheet, which parts of each piece are floors. The next marking says which parts are
2″ high or lower. The rules work the same for the player's card and for the AI.

## Goals

### Each piece is defined once
- The terrain is a fixed set of real objects. Each kind of piece (the ten on the sheet) is defined once: its outline,
  dense or light, and its parts (below).
- A map only places pieces: which piece, where, and how it is turned. Changing a piece's definition changes it on every
  map.
- Terrain areas work the same way. Each area shape (long strip, short strip, medium rectangle, large rectangle,
  diagonal corner) is defined once and placed. Areas that are joined into one objective area are placed as a group,
  as maps group them today.
- The existing 45 maps are converted once. Each traced outline on a map is fitted to the piece it matches, giving that
  piece's position and turn. A map outline that fits no defined piece is listed for the player to add to the sheet,
  not guessed.

### Parts of a piece
- **Floor**: where the player's floor marking overlaps a piece (the overlap only; the marking may stray past the
  piece's outline). Any model can cross a floor and end a move on it. For sight, a floor only obscures; it never blocks.
- **Low section** (2″ high or lower): any model can cross it; none can end on it. For sight it only obscures. (A
  very short model hidden behind a low wall is ignored.)
- **Wall**: every other part of a piece.

### Line of sight
- **Terrain area (unchanged):** sight is blocked when every line from the attacker to the target goes in and out of the
  same area. If only some lines pass through an area, the area neither blocks sight nor gives cover.
- **Dense piece:** a line that crosses a dense piece's walls is blocked. Its floors and low sections don't block; they
  only obscure (below). A model standing on a floor is usually under it, so the walls around it block its lines in and
  out like any others.
- **Light piece:** doesn't block sight.
- **Visible:** a target model is visible when any point of an attacking model sees any point of it, as now.

### Cover
A target model is in cover against an attacking model in either case:
- **Obscured:** no single point on the attacking model sees the whole target model clear. A line counts as clear when
  it touches no piece at all (dense or light, walls, low sections or floors). So seen clear from the front of the
  attacker's base but not from the back means no cover.
- **Touching an area:** the target model touches a terrain area, as now, and its keywords qualify (INFANTRY or SWARM,
  as now).

The unit-level rule stays: a target unit has cover against an attacking model when every target model that attacker
sees is in cover.

### Movement
- **Light piece:** any model can move through it.
- **Dense piece:** INFANTRY, BEASTS, SWARM and MOBILE models can move through its walls. Other models can cross only
  its floors and low sections.
- **Ending a move:** no model can end on any part of a piece except a floor.
- **Problems are warnings:** as with today's terrain problems, the move is allowed and the card names the problem. The
  rules data or the positions may be wrong.
- **Vertical movement** (climbing between floors) is out of scope.

### On the board
Floors are drawn lighter than the rest of a piece, and low sections have their own shade, so the player can see where
a model may end.

## Non-goals
- Heights other than "2″ or lower", and climbing.
- Moves that route around pieces. Whether a charge is allowed stays the straight-line distance, ignoring all terrain;
  the charger must still be able to make a legal move that ends within 2″, which the move checks here report on.
- Line of sight in 3D.

## Approaches
1. **A piece catalogue plus placements (chosen).** The ten pieces and five area shapes are stored once, with their
   parts. Each map stores placements (piece, position, turn). When a map loads, the engine places the catalogue shapes
   to build the same feature lists it uses today, plus the floor and low parts. The browser, the AI and saved games
   all read placements, so a piece is fixed in one place for everyone.
2. **Bake the parts into each map's traced outlines.** No new data model, but every map keeps its own slightly
   different tracing, and a corrected piece would have to be re-baked into all 45 maps.
3. **Hand-trace floors per map.** 45 maps by hand: slow, and the maps would drift apart.

### Converting the existing maps
A one-off step fits every traced outline to its catalogue piece. It reads the outlines where they are stored, works
out each piece's position and turn, and writes the placements. It runs inside the database, so the outlines never
need to be opened to unsigned readers. The old traced rows stay until the placements are checked on the board.

## My calls (correct any)
- **Pieces are turned, never mirrored.** They are physical objects. If a map's outline only fits a mirrored piece, it
  is listed as a misfit instead.
- **The sheet's outlines are the definitions.** They were traced from map gw-2026-12, so they are approximate; a
  better outline can replace one later and every map follows.
- **Pieces 2 and 10 are 2″ or lower all over.** Both are light, so the only effect is that no model ends a move on them.
- **Dense pieces use the rules' list.** INFANTRY, BEASTS, SWARM and MOBILE cross dense pieces, following the core rule
  you showed. Today's obstacle check also lets MONSTER and FLY models cross; that list stays for hand-placed obstacles.
- **Your sheet labels:** "no model can stand on any part of these terrain features" (by piece 1) is already the
  general rule above. The unfinished "infantry and" label I've left aside.
- **The AI's visibility tool** reports the new reasons ("blocked by a dense piece", "obscured by a piece") and
  MCP.md describes the rules.

## Left to the builder
- The geometry: how "inside a wall but not a floor" is tested along a line, and how many sample points a footprint uses.
- The shades used on the board.
