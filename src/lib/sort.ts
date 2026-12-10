import { useState } from "react";

export type SortKey = "name" | "size" | "modified";
export interface Sort {
  key: SortKey;
  desc: boolean;
}

const STORE = "r2rack-sort";
const collator = new Intl.Collator("en-US", { numeric: true, sensitivity: "base" });

function saved(): Sort {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? "");
    if (["name", "size", "modified"].includes(s.key)) return { key: s.key, desc: !!s.desc };
  } catch {
    // Nothing saved yet.
  }
  return { key: "name", desc: false };
}

/** The list order, shared by the R2 and server lists and kept between launches. */
export function useSort() {
  const [sort, setSort] = useState<Sort>(saved);
  const toggle = (key: SortKey) => {
    // Same column flips the order; a new column starts A–Z, or largest/newest first.
    const next = sort.key === key ? { key, desc: !sort.desc } : { key, desc: key !== "name" };
    localStorage.setItem(STORE, JSON.stringify(next));
    setSort(next);
  };
  return { sort, toggle };
}

interface Sortable {
  name: string;
  size?: number | null;
  /** Server entries. */
  modified?: number | null;
  /** R2 objects. */
  lastModified?: number | null;
}

/**
 * Folders stay above files. Files follow the chosen column (ties by name);
 * folders follow the name, in the chosen direction only when sorting by name.
 */
export function sortRows<T extends Sortable>(folders: T[], files: T[], sort: Sort): T[] {
  const byName = (a: T, b: T) => collator.compare(a.name, b.name);
  const dir = sort.desc ? -1 : 1;
  const nameDir = sort.key === "name" ? dir : 1;
  const value = (r: T) => (sort.key === "size" ? r.size : (r.modified ?? r.lastModified)) ?? -1;
  const fileCmp =
    sort.key === "name"
      ? (a: T, b: T) => dir * byName(a, b)
      : (a: T, b: T) => dir * (value(a) - value(b)) || byName(a, b);
  return [...[...folders].sort((a, b) => nameDir * byName(a, b)), ...[...files].sort(fileCmp)];
}
