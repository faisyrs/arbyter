# Unit warnings and Unit IDs layers

## Intent

Problems with units on the table should show on the table, on the models concerned, without the player having to look
for them; and every model should be nameable unambiguously in conversation (with Mike or the AI).

## Decided (with Mike, 2026-12-04)

1. **Unit warnings layer.** Each model a warning names gets a ring (red: a problem; amber: a caution), and a short
   note sits by its unit with the warning ("model #1 out of coherency (2.14″)", "out of its deployment zone", "ends in
   dense terrain", "within engagement range"). Units without warnings show nothing.
2. **Turns itself on and off.** When any warning naming a unit or model appears, the layer switches on and remembers
   what it was; when the last goes away it returns to that. A player's own toggle while it is auto-on holds until the
   warnings clear.
3. **Which warnings, for both armies:** coherency for every unit on the table, checked after every change; move problems
   for units moved this phase (terrain, walls, enemies in the way, off the board, over the allowance); deployment
   problems while deploying (outside the deployment zone, a dedicated transport with no unit embarked).
4. **Unit IDs layer** (manual, off by default, like Terrain IDs): every model labelled `<unit id>#<model number>`
   (`36#1`), the same numbers the AI's tools use (`get_unit` lists models as `#n`, `remove_models` takes them). Model
   numbers stay with a model after casualties.
5. Warnings name models by those same numbers ("Mek Gunz 2 model #1"), not by position in the list.

## Non-goals

- New checks: the layer shows the warnings the engine already works out.
