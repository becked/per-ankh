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
//
// A grant of a unit class gets the unit `Player.getBonusUnitType`
// (PlayerBonus.cs:9097) gives, from the techs the player had by the row's
// turn. `Player.makeTechAcquired` (Player.cs:8507) logs every tech as
// TECH_DISCOVERED, which the save keeps for the whole game, so
// completed_techs holds each tech's first turn. A tech from the row's own turn
// counts: `Player.processTurn` (Player.cs:16825) completes research in
// `processYields` before `doEventTriggers` fires events. An offer not taken is
// resolved the same way, because the game's offer text names that unit
// (`HelpText.buildBonusHelp`, HelpText.Bonus.cs:4200).

import {
	BONUS_UNIT_CLASSES,
	MERCENARY_EVENTS,
	type MercenaryAcceptOption,
} from "../../generated/mercenary-events.js";
import { UNIT_STATS } from "../../generated/unit-stats.js";
import type { EventOptionChosen, EventStory } from "../parsers/events.js";
import type { MercenaryEventInfo, PlayerTech } from "../types.js";
import { strCmp } from "./_helpers.js";

// `getBonusUnitType`: the class's first unit, replaced by each later unit of
// a higher priority whose TechPrereq the player has acquired.
function bonusUnitType(
	unitClass: string,
	acquired: (tech: string) => boolean,
): string | null {
	let best: string | null = null;
	let bestPriority = -1;
	for (const { unit_type, priority } of BONUS_UNIT_CLASSES[unitClass] ?? []) {
		const tech = UNIT_STATS[unit_type]?.tech ?? null;
		if (
			best === null ||
			(priority > bestPriority && (tech === null || acquired(tech)))
		) {
			best = unit_type;
			bestPriority = priority;
		}
	}
	return best;
}

export function deriveMercenaryEvents(
	eventStories: EventStory[],
	optionsChosen: EventOptionChosen[],
	completedTechs: ReadonlyArray<
		Pick<PlayerTech, "player_id" | "tech" | "completed_turn">
	>,
): MercenaryEventInfo[] {
	const chosenBy = new Map<number, Set<string>>();
	for (const c of optionsChosen) {
		let set = chosenBy.get(c.playerXmlId);
		if (!set) chosenBy.set(c.playerXmlId, (set = new Set()));
		set.add(c.option);
	}
	const techTurnsBy = new Map<number, Map<string, number>>();
	for (const t of completedTechs) {
		let turns = techTurnsBy.get(t.player_id);
		if (!turns) techTurnsBy.set(t.player_id, (turns = new Map()));
		turns.set(t.tech, t.completed_turn);
	}

	const out: MercenaryEventInfo[] = [];
	for (const story of eventStories) {
		if (story.primaryCharacterXmlId !== null || story.cityXmlId !== null) {
			continue;
		}
		if (!Object.hasOwn(MERCENARY_EVENTS, story.eventType)) continue;
		const def = MERCENARY_EVENTS[story.eventType];
		const chosen = chosenBy.get(story.playerXmlId);
		const techTurns = techTurnsBy.get(story.playerXmlId);
		const acquired = (tech: string): boolean => {
			const turn = techTurns?.get(tech);
			return turn != null && turn <= story.occurredTurn;
		};
		const unitOf = (o: MercenaryAcceptOption): string | null =>
			o.unit_type ??
			(o.unit_class != null ? bonusUnitType(o.unit_class, acquired) : null);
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
				unit_type: unitOf(o),
				unit_class: o.unit_class,
				units: o.units,
			});
		}
		if (taken.length > 0) continue;

		const only = def.options.length === 1 ? def.options[0] : null;
		out.push({
			...base,
			taken: false,
			unit_type: only ? unitOf(only) : null,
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
