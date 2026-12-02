// The page's own module source as one text, for the tests that check how the app uses the engine: js/hud.js and the
// modules under js/ui and js/card.
import { readFileSync, readdirSync } from "node:fs";

const js = new URL("../js/", import.meta.url);
const dir = (d) => readdirSync(new URL(d, js)).filter((f) => f.endsWith(".js")).sort().map((f) => d + f);

export function appSource() {
  return ["hud.js", ...dir("ui/"), ...dir("card/")].map((f) => readFileSync(new URL(f, js), "utf8")).join("\n");
}
