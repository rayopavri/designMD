import type { Conversion, QualityReview, Refusals } from "@/lib/db/queries/admin-insights";
import { BORDER, INK, LIME, MONO, MUTED, PEACH, SUB, SURFACE } from "@/lib/ui-data/tokens";

const fmt = (v: number) => v.toLocaleString();

function Panel({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border p-4" style={{ borderColor: BORDER, background: SURFACE }}>
      <h2 className="text-[10.5px] uppercase tracking-[0.18em]" style={{ fontFamily: MONO, color: MUTED }}>
        {title}
      </h2>
      <p className="mt-1 text-[11.5px]" style={{ color: MUTED }}>
        {note}
      </p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Figure({ label, value, color = INK }: { label: string; value: string; color?: string }) {
  return (
    <div>
      <div className="text-[20px] tabular-nums" style={{ color }}>
        {value}
      </div>
      <div className="text-[11.5px]" style={{ color: SUB }}>
        {label}
      </div>
    </div>
  );
}

const STATUS_LABELS: Array<[string, string]> = [
  ["published", "published"],
  ["pending_review", "waiting for review"],
  ["personal", "private drafts"],
  ["rejected", "rejected"],
  ["archived", "archived"],
  ["flagged", "flagged"],
];

function daysAgo(iso: string | null): string {
  if (!iso) return "—";
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "1 day" : `${days} days`;
}

export function InsightPanels({
  conversion,
  quality,
  refusals,
  ranged,
}: {
  conversion: Conversion;
  quality: QualityReview;
  refusals: Refusals;
  ranged: boolean;
}) {
  const period = ranged ? "in this period" : "so far";
  const statuses = STATUS_LABELS.filter(([key]) => (quality.byStatus[key] ?? 0) > 0);
  return (
    <div className="mt-3 grid gap-3 lg:grid-cols-3">
      <Panel
        title="Sign-up conversion"
        note={`Designs signed-out visitors finished ${period}, and how many were then claimed by signing up or in.`}
      >
        <div className="grid grid-cols-3 gap-4">
          <Figure
            label="converted"
            value={conversion.rate === null ? "—" : `${conversion.rate}%`}
            color={conversion.rate === null ? MUTED : INK}
          />
          <Figure label="signed-out designs" value={fmt(conversion.signedOutDesigns)} />
          <Figure label="claimed" value={fmt(conversion.claimedDesigns)} />
        </div>
        <div className="mt-3 text-[12px]" style={{ color: SUB }}>
          by {fmt(conversion.claimingAccounts)} account{conversion.claimingAccounts === 1 ? "" : "s"}
        </div>
      </Panel>

      <Panel title="Quality and review" note={`Designs generated ${period}. The queue is as of now.`}>
        <div className="grid grid-cols-3 gap-4">
          <Figure
            label="average score"
            value={quality.averageScore === null ? "—" : String(quality.averageScore)}
            color={quality.averageScore === null ? MUTED : quality.averageScore >= 70 ? LIME : quality.averageScore >= 50 ? PEACH : INK}
          />
          <Figure
            label="score 70+"
            value={quality.highScoreRate === null ? "—" : `${quality.highScoreRate}%`}
          />
          <Figure label="in review queue" value={fmt(quality.queueSize)} color={quality.queueSize ? PEACH : INK} />
        </div>
        <div className="mt-3 text-[12px]" style={{ color: SUB }}>
          {statuses.length
            ? statuses.map(([key, label]) => `${fmt(quality.byStatus[key])} ${label}`).join(" · ")
            : "No designs yet"}
          {quality.queueSize ? ` · oldest waiting ${daysAgo(quality.oldestWaitingSince)}` : ""}
        </div>
      </Panel>

      <Panel
        title="Limits and refusals"
        note={`Generations refused by the rate limits ${period}. Recorded from this release on.`}
      >
        <div className="grid grid-cols-3 gap-4">
          <Figure label="refused" value={fmt(refusals.total)} color={refusals.total ? PEACH : INK} />
          <Figure label="signed-out" value={fmt(refusals.signedOut)} />
          <Figure label="signed-in" value={fmt(refusals.signedIn)} />
        </div>
        <div className="mt-3 text-[12px]" style={{ color: SUB }}>
          {fmt(refusals.accounts)} account{refusals.accounts === 1 ? "" : "s"} hit the hourly limit ·{" "}
          {fmt(refusals.siteCap)} turned away by the daily cap or a pause
        </div>
      </Panel>
    </div>
  );
}
