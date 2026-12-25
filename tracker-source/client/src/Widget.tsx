// Home-screen widget: Priyesh Marvel Verse ka live subscriber count,
// agle milestone tak ka progress ring, aur bade size me growth trend.
// Tap karne par host pura tracker kholta hai, isliye widget par koi
// button nahi hai. Count wahi getStats action se aata hai jo page use
// karta hai, to widget aur page hamesha ek hi number dikhate hain.

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { readStatsCache, writeStatsCache } from "./lastKnown";
import { widgetId } from "./spaceTarget";
import { Glance, PhotoWithDetail, Progress, WidgetFrame } from "./widget-kit";
import avatarUrl from "./assets/channel-avatar.jpg";

const MILESTONES = [
  250, 500, 750, 1000, 1500, 2000, 2500, 5000, 7500, 10000, 25000, 50000,
  100000, 250000, 500000, 1000000,
];

const inr = new Intl.NumberFormat("en-IN");

export function Widget() {
  // Pichhla count turant dikhta hai, loading text nahi aata.
  const [cachedStats] = useState(() => readStatsCache());
  const stats = useQuery({
    queryKey: ["stats"],
    queryFn: () => api.getStats({}),
    // Host widget ko picture ki tarah leta hai aur apne refresh par
    // dobara leta hai; khula rehne par ye poll count taaza rakhta hai.
    // Ye space ka ek hi (default) widget hai — space.json me alag
    // widgets entry nahi hai, taaki home-screen picker me space dikhe.
    refetchInterval: 30_000,
  });
  const fetched = stats.data?.current ?? null;
  // Ek baar count aa jaye to widget par wahi rahe, beech me khaali
  // poll par koi loading text na aaye. Shuruaat pichhle count se.
  // Server se purana snapshot aaye to wo taaze cache ko peeche na
  // le jaye (old stat wala bug).
  const [sticky, setSticky] = useState<typeof fetched>(
    () => cachedStats?.current ?? null,
  );
  useEffect(() => {
    if (!fetched) return;
    setSticky((prev) =>
      !prev ||
      new Date(fetched.fetched_at).getTime() >=
        new Date(prev.fetched_at).getTime()
        ? fetched
        : prev,
    );
  }, [fetched]);
  const current =
    fetched &&
    (!sticky ||
      new Date(fetched.fetched_at).getTime() >=
        new Date(sticky.fetched_at).getTime())
      ? fetched
      : sticky;
  const serverHistory = stats.data?.history;
  const history = (() => {
    const seen = new Set<string>();
    return [...(cachedStats?.history ?? []), ...(serverHistory ?? [])]
      .filter((p) => {
        const key = `${p.t}:${p.subscribers}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => a.t.localeCompare(b.t))
      .slice(-1500);
  })();

  // Taaza count save rakho, taaki widget aur page dono khulte hi
  // last known number dikhayein.
  useEffect(() => {
    if (fetched) writeStatsCache({ current: fetched, history });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetched]);
  const goal = current
    ? (MILESTONES.find((m) => m > current.subscribers) ??
      current.subscribers + 1000000)
    : 250;
  const trend = history.slice(-60).map((p) => p.subscribers);

  return (
    <WidgetFrame>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        <PhotoWithDetail
          photo={{
            src: avatarUrl,
            alt: "Priyesh Marvel Verse channel logo",
            title: "Priyesh Marvel Verse",
            subtitle: "LIVE",
          }}
        >
          {current ? (
            <Progress
              label="Priyesh Marvel"
              value={current.subscribers}
              goal={goal}
              unit="subs"
              caption={`Only ${inr.format(goal - current.subscribers)} to go to ${inr.format(goal)}! Total views ${inr.format(current.views)}`}
              trend={trend.length > 1 ? trend : undefined}
            />
          ) : (
            <Glance
              label="Priyesh Marvel Verse"
              value="—"
              unit="subs"
              caption={
                stats.isPending
                  ? "Live subscriber count"
                  : "Tap to open the tracker"
              }
            />
          )}
        </PhotoWithDetail>
      </div>
    </WidgetFrame>
  );
}
