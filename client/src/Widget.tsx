import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { ACCENTS, formatCount, nextMilestone, type Channel } from "./subs";
import { WidgetFrame, useWidgetSize } from "./widget-kit";

const FULL_NAMES: Record<string, string> = {
  gamer: "Priyesh Gamer",
  marvel: "Marvel Verse",
  rahasya: "Rahasya Duniya",
  stickman: "Dark Stickman",
};
const SHORT_NAMES: Record<string, string> = {
  gamer: "Gamer",
  marvel: "Marvel",
  rahasya: "Rahasya",
  stickman: "Stickman",
};

// One layout for every widget size: header with the combined total, then
// all four channels with their own counts. Sizes scale with the actual box
// via container-query units (see .subs-widget in theme.css), so small,
// medium and large all show every channel.
export function Widget() {
  const size = useWidgetSize();
  const subs = useQuery({
    queryKey: ["subs"],
    queryFn: () => api.getSubs({}),
    refetchInterval: 10_000,
  });
  const data = subs.data;
  const channels = data?.channels ?? [];
  const total = data?.total ?? null;
  const round = size === "watch_round";

  return (
    <WidgetFrame>
      <div className="subs-widget text-[var(--text)]">
        <div
          className="flex h-full flex-col"
          style={{ padding: round ? "24px 26px" : "11px 13px" }}
        >
          <div className="flex items-center justify-between" style={{ gap: 10 }}>
            <div className="flex items-center gap-1.5">
              <span className="live-dot inline-block h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden />
              <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.18em", color: "var(--accent)", whiteSpace: "nowrap" }}>
                LIVE<span className="subs-word"> SUBS</span>
              </span>
            </div>
            <p className="num subs-total">
              {total !== null ? formatCount(total) : "—"}
              <span className="subs-total-label"> total</span>
            </p>
          </div>

          <div className="flex flex-1 flex-col justify-evenly" style={{ marginTop: 4 }}>
            {channels.map((c) => (
              <Row key={c.key} channel={c} />
            ))}
            {channels.length === 0 && (
              <p style={{ fontSize: 13, color: "var(--dim)" }}>Counts load ho rahe hain…</p>
            )}
          </div>
        </div>
      </div>
    </WidgetFrame>
  );
}

function Row({ channel }: { channel: Channel }) {
  const accent = ACCENTS[channel.key] ?? "var(--accent)";
  const milestone = channel.subsNumber !== null ? nextMilestone(channel.subsNumber) : null;
    return (
    <div>
      <div className="flex items-center" style={{ gap: 8 }}>
        {channel.avatarUrl ? (
          <img
            src={channel.avatarUrl}
            alt=""
            className="subs-avatar shrink-0 rounded-full object-cover"
            style={{ boxShadow: `0 0 0 2px ${accent}` }}
          />
        ) : (
          <span
            aria-hidden
            className="num subs-avatar flex shrink-0 items-center justify-center rounded-full text-white"
            style={{ backgroundColor: accent, fontWeight: 700 }}
          >
            {channel.title.charAt(0)}
          </span>
        )}
        <span className="subs-name min-w-0 flex-1 truncate">
          <span className="name-full">{FULL_NAMES[channel.key] ?? channel.title}</span>
          <span className="name-short">{SHORT_NAMES[channel.key] ?? channel.title}</span>
        </span>
        <span className="num subs-count shrink-0">
          {channel.subsText ?? "—"}
        </span>
      </div>
      {milestone && (
        <div
          className="subs-bar overflow-hidden rounded-full"
          style={{ height: 4, marginTop: 5, backgroundColor: "var(--surface-2)" }}
        >
          <div
            className="h-full rounded-full"
            style={{ width: `${Math.max(2, milestone.progress * 100)}%`, backgroundColor: accent }}
          />
        </div>
      )}
    </div>
  );
}
