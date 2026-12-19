import { ChevronDown, Search } from "lucide-react";
import { BORDER, INK, MUTED, SUB, SURFACE, VIOLET } from "@/lib/ui-data/tokens";
import {
  useLibraryFilters,
  type IndustryFilter,
  type IndustryOption,
} from "@/lib/ui-data/libraryFilters";

type Props = {
  query: string;
  onQueryChange: (v: string) => void;
  options: IndustryOption[];
};

const LABEL_CLASS = "block text-[12px] mb-3 font-medium";

export function LibraryFilterPanel({ query, onQueryChange, options }: Props) {
  const { filters, setIndustry } = useLibraryFilters();

  return (
    <div className="space-y-6 md:space-y-8">
      <div>
        <label htmlFor="library-search" className={LABEL_CLASS} style={{ color: MUTED }}>
          Search
        </label>
        <div className="relative">
          <Search
            aria-hidden
            className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: MUTED }}
          />
          <input
            id="library-search"
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Linear, Figma, Stripe…"
            className="w-full h-10 md:h-9 rounded-md border pl-9 pr-3 text-[16px] md:text-[12.5px]"
            style={{ borderColor: BORDER, background: SURFACE, color: INK }}
          />
        </div>
      </div>

      {/* Phones: one native select, so the results start a screen sooner. */}
      <div className="md:hidden">
        <label htmlFor="library-industry" className={LABEL_CLASS} style={{ color: MUTED }}>
          Industry
        </label>
        <div className="relative">
          <select
            id="library-industry"
            value={filters.industry}
            onChange={(e) => setIndustry(e.target.value as IndustryFilter)}
            className="w-full h-10 appearance-none rounded-md border pl-3 pr-9 text-[16px]"
            style={{ borderColor: BORDER, background: SURFACE, color: INK }}
          >
            {options.map((o) => (
              <option key={o.value || "all"} value={o.value}>
                {o.label} ({o.count})
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none h-4 w-4 absolute right-3 top-1/2 -translate-y-1/2"
            style={{ color: MUTED }}
          />
        </div>
      </div>

      {/* Tablet and up: the full list, as one radio group. */}
      <fieldset className="hidden md:block">
        <legend className={LABEL_CLASS} style={{ color: MUTED }}>
          Industry
        </legend>
        <div className="space-y-1.5">
          {options.map((o) => (
            <Row
              key={o.value || "all"}
              label={o.label}
              count={o.count}
              value={o.value || "all"}
              checked={filters.industry === o.value}
              onChange={() => setIndustry(o.value)}
            />
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function Row({
  label,
  count,
  value,
  checked,
  onChange,
}: {
  label: string;
  count: number;
  value: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex items-center gap-2.5 text-[12.5px] cursor-pointer">
      <input
        type="radio"
        name="library-industry"
        value={value}
        checked={checked}
        onChange={onChange}
        className="sr-only"
      />
      {/* The input is visually hidden; globals.css rings the whole row on keyboard focus. */}
      <span
        aria-hidden
        className="relative inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border shrink-0"
        style={{ borderColor: checked ? VIOLET : BORDER, background: SURFACE }}
      >
        {checked ? (
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: VIOLET }} />
        ) : null}
      </span>
      <span className="flex-1 truncate" style={{ color: checked ? INK : SUB }}>
        {label}
      </span>
      <span className="tabular-nums text-[12px]" style={{ color: MUTED }}>
        {count}
      </span>
    </label>
  );
}
