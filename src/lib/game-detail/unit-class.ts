// The classes of military unit, shared by game detail and the Worker's stats.
// It has no imports, so the Worker can use it.

export type UnitClass = "Infantry" | "Ranged" | "Mounted" | "Siege" | "Water";

// The game's five military unit cycles (unit.xml <UnitCycle>) and our labels
// for them. Civilians, scouts, caravans and disciples are in other cycles and
// have no class.
export const MILITARY_CYCLE_CLASS: Readonly<Record<string, UnitClass>> = {
	UNITCYCLE_MILITARY_INFANTRY: "Infantry",
	UNITCYCLE_MILITARY_RANGED: "Ranged",
	UNITCYCLE_MILITARY_MOUNTED: "Mounted",
	UNITCYCLE_MILITARY_SIEGE: "Siege",
	UNITCYCLE_MILITARY_WATER: "Water",
};
