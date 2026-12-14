// Joins parsed Religion[] against players to resolve founder_nation, and
// against the THEOLOGY_ESTABLISHED permanent logs for each religion's theology
// history. ORDER BY r.founded_turn NULLS LAST, r.religion_name.

import { LINKED_PLAYER } from "../../utils/regex.js";
import type { EventLog } from "../parsers/events.js";
import type { Player } from "../parsers/players.js";
import type { Religion } from "../parsers/religions.js";
import type { GameReligion, GameReligionTheology } from "../types.js";
import { playerByXmlId, strCmp } from "./_helpers.js";

export function deriveGameReligions(
	religions: Religion[],
	players: Player[],
	eventLogs: EventLog[],
): GameReligion[] {
	const playerMap = playerByXmlId(players);
	const theologyHistory = deriveTheologyHistory(eventLogs);

	const out: GameReligion[] = religions.map((r) => ({
		religion_name: r.religionName,
		founded_turn: r.foundedTurn,
		founder_nation:
			r.founderPlayerXmlId !== null
				? (playerMap.get(r.founderPlayerXmlId)?.nation ?? null)
				: null,
		founder_player_xml_id: r.founderPlayerXmlId,
		head_character_xml_id: r.headCharacterXmlId,
		holy_city_xml_id: r.holyCityXmlId,
		theologies: r.theologies,
		theology_history: theologyHistory.get(r.religionName) ?? [],
	}));

	// `NULLS LAST` on founded_turn — null entries sort after everything else.
	out.sort((a, b) => {
		const aT = a.founded_turn;
		const bT = b.founded_turn;
		if (aT === null && bT === null) {
			return strCmp(a.religion_name, b.religion_name);
		}
		if (aT === null) return 1;
		if (bT === null) return -1;
		return aT - bT || strCmp(a.religion_name, b.religion_name);
	});
	return out;
}

// Each religion's theologies in the order they were established.
// `Game.setReligionTheology` (Game.cs:7055) pushes one THEOLOGY_ESTABLISHED log
// to every player, with the religion in Data1 and the theology in Data2, so the
// per-player copies are deduped on (religion, theology, turn). The log names
// the establishing player only in its text, as a player link; a copy without
// one leaves the player to the next copy that has it. The same call
// increments that player's <TheologyEstablishedCount> (Game.cs:7079), which
// counts per theology and has no religion or turn to join on.
function deriveTheologyHistory(
	eventLogs: EventLog[],
): Map<string, GameReligionTheology[]> {
	const byKey = new Map<string, GameReligionTheology & { religion: string }>();
	for (const log of eventLogs) {
		if (log.logType !== "THEOLOGY_ESTABLISHED") continue;
		if (log.data1 === null || log.data2 === null) continue;
		const key = `${log.data1}|${log.data2}|${log.turn}`;
		const linked = log.description?.match(LINKED_PLAYER)?.[1];
		const playerXmlId = linked != null ? Number(linked) : null;
		const prev = byKey.get(key);
		if (prev === undefined) {
			byKey.set(key, {
				religion: log.data1,
				theology: log.data2,
				turn: log.turn,
				player_xml_id: playerXmlId,
			});
		} else if (prev.player_xml_id === null) {
			prev.player_xml_id = playerXmlId;
		}
	}

	const out = new Map<string, GameReligionTheology[]>();
	for (const { religion, ...entry } of byKey.values()) {
		const list = out.get(religion) ?? [];
		list.push(entry);
		out.set(religion, list);
	}
	for (const list of out.values()) {
		list.sort((a, b) => a.turn - b.turn || strCmp(a.theology, b.theology));
	}
	return out;
}
