// The English title of a mercenary event zType.
//
// Relative imports only, so the Worker can import this module through the
// Explore ask vocabulary, for the reason game-names.ts gives. Not in
// game-names.ts: game-detail/helpers.ts imports that module, eager pages
// import helpers.ts, and the table would land in their chunk.

import { MERCENARY_EVENTS } from "../generated/mercenary-events";
import { formatEnum } from "./formatting";

// The baked title, else the generic formatter. Shared by the Military rail's
// tooltip and the Explore mercenary_event vocabulary.
export const mercenaryEventTitle = (event: string): string =>
	Object.hasOwn(MERCENARY_EVENTS, event)
		? MERCENARY_EVENTS[event].title
		: formatEnum(event, "EVENTSTORY_");
