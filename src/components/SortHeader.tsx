import { ArrowDown, ArrowUp } from "lucide-react";
import { cx } from "./ui";
import type { Sort, SortKey } from "../lib/sort";

/** A column title that sorts the list; the active one shows its direction. */
export default function SortHeader({
  label,
  column,
  sort,
  onSort,
  className,
}: {
  label: string;
  column: SortKey;
  sort: Sort;
  onSort: (k: SortKey) => void;
  className?: string;
}) {
  const active = sort.key === column;
  const Arrow = sort.desc ? ArrowDown : ArrowUp;
  return (
    <span
      role="columnheader"
      aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
      className={className}
    >
      <button
        onClick={() => onSort(column)}
        className={cx(
          "-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors duration-150 ease-out hover:bg-raised hover:text-fg",
          active && "text-fg-2",
        )}
      >
        {label}
        {active && <Arrow size={12} />}
      </button>
    </span>
  );
}
