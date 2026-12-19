"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { ItemCard } from "@/components/ui/ItemCard";
import { useRelatedBundles } from "@/hooks/useRelatedBundles";
import { BORDER, BORDER_SOFT, MUTED, SUB, VIOLET } from "@/lib/ui-data/tokens";
import { industryLabel, usableIndustry } from "@/lib/ui-data/industries";

/**
 * "Related design skills": same industry, else same category, with shared
 * design styles ranked higher (see getRelatedBundles). Renders nothing while loading
 * or when there are no matches, so the section never shows an empty shell.
 */
export function RelatedSkills({ slug }: { slug: string }) {
  const { items, loading, sourceIndustry, sourceCategoryName } = useRelatedBundles(slug);
  if (loading || items.length === 0) return null;

  const industry = usableIndustry(sourceIndustry);
  const groupName = industry ? industryLabel(industry) : sourceCategoryName;
  const sameGroup = industry ? items.filter((it) => it.industry === industry).length : 0;
  const seeAllHref = industry ? `/library?industry=${industry}` : "/library";

  return (
    <section className="border-b" style={{ borderColor: BORDER_SOFT }}>
      <div className="mx-auto max-w-6xl px-6 lg:px-8 py-16">
        <div className="grid grid-cols-12 gap-y-8 lg:gap-x-8">
          <div className="col-span-12 lg:col-span-3">
            <h2 className="text-[28px] leading-[1.08] font-medium tracking-[-0.018em]">
              Related design skills
            </h2>
            <p className="mt-5 text-[13.5px] leading-[1.6]" style={{ color: SUB }}>
              {industry && sameGroup === items.length
                ? `More from ${groupName}, closest style first.`
                : groupName
                  ? `Brands close to this one, starting with ${groupName}.`
                  : "Brands close to this one."}
            </p>
          </div>
          <div className="col-span-12 lg:col-span-9">
            <div
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px border"
              style={{ background: BORDER, borderColor: BORDER }}
            >
              {items.map((it) => (
                <ItemCard key={it.id} item={it} />
              ))}
            </div>
            <div className="mt-5 flex justify-end">
              <Link
                href={seeAllHref}
                className="inline-flex items-center gap-1.5 text-[12px] font-medium"
                style={{ color: MUTED }}
              >
                {industry ? `See all in ${groupName}` : "See the library"}
                <ArrowUpRight className="h-3 w-3" style={{ color: VIOLET }} />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
