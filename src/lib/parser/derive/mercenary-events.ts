// Every mercenary event each player was offered, and whether they took the
// unit. A mercenary event is one MERCENARY_EVENTS lists: an option grants the
// chooser units through a bonus flagged `bMercenaryUnit`
// (scripts/bake-mercenary-events.ts says which and why).
//
// Two records in the save, neither complete on its own:
//
//   - Firing: `<AllEventStoryTurn>` maps an event to the last turn it fired
//     for that player: `Player.doEventStory` (PlayerEvent.cs:13989) calls
//     `setAllEventStoryTurn` with the current turn. It is the one per-player
//     event-turn container keyed by the bare EVENTSTORY_* zType; the family,
//     tribe, religion and player containers prefix a subject. So a
//     player-level story row (no character, no city) whose type is a
//     mercenary event came from it.
//   - Choice: the option sets (parseEventOptionsChosen). They carry no turn
//     and no count, so an event that fired twice and was taken once reads as
//     taken. No accept option is shared between events, so an accept option
//     found names its event.
//
// Rows, per player and per mercenary event in that player's
// <AllEventStoryTurn>: one taken row per accept option found in the option
// sets, in the event's option order, or one row not taken when none is. Not
// taken covers a declined offer and an event that fired on the save's last
// turn with the choice still pending. Every seat gets rows, AI included.
//
// A seat that took the same accept option more than once still has one row,
// with the units of one take and the last firing turn. One seat across
// test-data/saves/ took Mercenary Axemen three times. `Player.doBonus`
// (PlayerBonus.cs:5030) calls `incrementBonusCount`, so `<BonusCount>` counts
// each run of a bonus. The derivation does not read that count. The count is
// per bonus. A bonus can run for more than one option:
// BONUS_EVENTOPTION_MERCENARY_HORSEMAN runs for EVENTOPTION_MERCENARY_HORSEMAN
// and EVENTOPTION_RAID_MERCENARIES_1. So a count does not always say which
// option ran.

import { MERCENARY_EVENTS } from "../../generated/mercenary-events.js";
import type { EventOptionChosen, EventStory } from "../parsers/events.js";
import type { MercenaryEventInfo } from "../types.js";
import { strCmp } from "./_helpers.js";

export function deriveMercenaryEvents(
	eventStories: EventStory[],
	optionsChosen: EventOptionChosen[],
): MercenaryEventInfo[] {
	const chosenBy = new Map<number, Set<string>>();
	for (const c of optionsChosen) {
		let set = chosenBy.get(c.playerXmlId);
		if (!set) chosenBy.set(c.playerXmlId, (set = new Set()));
		set.add(c.option);
	}

	const out: MercenaryEventInfo[] = [];
	for (const story of eventStories) {
		if (story.primaryCharacterXmlId !== null || story.cityXmlId !== null) {
			continue;
		}
		if (!Object.hasOwn(MERCENARY_EVENTS, story.eventType)) continue;
		const def = MERCENARY_EVENTS[story.eventType];
		const chosen = chosenBy.get(story.playerXmlId);
		const base = {
			player_xml_id: story.playerXmlId,
			event: story.eventType,
			turn: story.occurredTurn,
		};

		const taken = def.options.filter((o) => chosen?.has(o.option));
		for (const o of taken) {
			out.push({
				...base,
				taken: true,
				unit_type: o.unit_type,
				unit_class: o.unit_class,
				units: o.units,
			});
		}
		if (taken.length > 0) continue;

		const only = def.options.length === 1 ? def.options[0] : null;
		out.push({
			...base,
			taken: false,
			unit_type: only?.unit_type ?? null,
			unit_class: only?.unit_class ?? null,
			units: 0,
		});
	}

	// By seat, then in the order they fired. A taken event's rows stay in its
	// option order: the sort is stable and they share every key compared.
	return out.sort(
		(a, b) =>
			a.player_xml_id - b.player_xml_id ||
			a.turn - b.turn ||
			strCmp(a.event, b.event),
	);
}
