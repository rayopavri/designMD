import type { ActiveUsers, GenerationHealth } from "@/lib/db/queries/admin-health";
import { BORDER, BORDER_SOFT, DANGER, INK, LIME, MONO, MUTED, PEACH, SUB, SURFACE } from "@/lib/ui-data/tokens";

const fmtNum = (n: number) => n.toLocaleString();

export function fmtDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 90) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function rateColor(rate: number | null) {
  if (rate === null) return MUTED;
  if (rate >= 90) return LIME;
  if (rate >= 75) return PEACH;
  return DANGER;
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border p-4" style={{ borderColor: BORDER, background: SURFACE }}>
      <h2 className="text-[10.5px] uppercase tracking-[0.18em]" style={{ fontFamily: MONO, color: MUTED }}>
        {title}
      </h2>
      {note ? (
        <p className="mt-1 text-[11.5px]" style={{ color: MUTED }}>
          {note}
        </p>
      ) : null}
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

export function HealthPanels({
  health,
  active,
  ranged,
}: {
  health: GenerationHealth;
  active: ActiveUsers;
  ranged: boolean;
}) {
  const { bySource } = health;
  return (
    <div className="mt-5 grid gap-3 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <Panel
          title="Generation health"
          note={`Every generation run started ${ranged ? "in this period" : "so far"}, including failed ones.`}
        >
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Figure
              label="success rate"
              value={health.successRate === null ? "—" : `${health.successRate}%`}
              color={rateColor(health.successRate)}
            />
            <Figure label="started" value={fmtNum(health.started)} />
            <Figure label="failed" value={fmtNum(health.failed)} color={health.failed ? DANGER : INK} />
            <Figure label="in progress" value={fmtNum(health.inProgress)} />
            <Figure label="typical time to DESIGN.md" value={fmtDuration(health.medianSeconds)} />
            <Figure label="slowest 10% take over" value={fmtDuration(health.p90Seconds)} />
            <div className="col-span-2 text-[12px] self-end" style={{ color: SUB }}>
              Started by: {fmtNum(bySource.signedIn)} signed-in · {fmtNum(bySource.signedOut)} signed-out ·{" "}
              {fmtNum(bySource.admin)} admin (bulk uploads and re-runs)
            </div>
          </div>

          {health.topFailures.length > 0 ? (
            <div className="mt-4 border-t pt-3" style={{ borderColor: BORDER_SOFT }}>
              <div className="text-[11.5px] mb-2" style={{ color: SUB }}>
                Most common failures
              </div>
              <ul className="space-y-1.5">
                {health.topFailures.map((f) => (
                  <li key={`${f.step}|${f.message}`} className="flex gap-3 text-[12px]">
                    <span className="tabular-nums w-8 shrink-0 text-right" style={{ color: DANGER }}>
                      {fmtNum(f.count)}×
                    </span>
                    <span className="shrink-0" style={{ fontFamily: MONO, color: SUB }}>
                      {f.step}
                    </span>
                    <span className="min-w-0 truncate" style={{ color: INK }} title={f.message}>
                      {f.message}
                    </span>
                    <span className="ml-auto shrink-0 whitespace-nowrap" style={{ color: MUTED }}>
                      last {new Date(f.lastAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Panel>
      </div>

      <Panel
        title="Active users"
        note="Signed-in people who opened the site, counted back from now (ignores the period filter)."
      >
        <div className="grid grid-cols-3 gap-4">
          <Figure label="last 24 h" value={fmtNum(active.last24h)} />
          <Figure label="last 7 days" value={fmtNum(active.last7d)} />
          <Figure label="last 30 days" value={fmtNum(active.last30d)} />
        </div>
        <div className="mt-3 text-[12px]" style={{ color: SUB }}>
          {active.total > 0
            ? `${Math.round((active.last30d / active.total) * 100)}% of ${fmtNum(active.total)} accounts active this month`
            : "No accounts yet"}
        </div>
      </Panel>
    </div>
  );
}
