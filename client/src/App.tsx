import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshStatusLine, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import {
  ACCENTS,
  deltaText,
  formatCount,
  nextMilestone,
  updatedLabel,
  type Channel,
} from "./subs";

export function App() {
  const queryClient = useQueryClient();
  const subs = useQuery({
    queryKey: ["subs"],
    queryFn: () => api.getSubs({}),
    refetchInterval: 10_000,
  });
  const refresh = useMutation({
    mutationFn: () => api.refreshSubs({}),
    onError: () => {},
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["subs"] }),
  });

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);

  const data = subs.data;
  const total = useAnimatedNumber(data?.total ?? null);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-2xl px-4 pb-10 sm:px-6">
        {/* Live bar */}
        <div className="flex items-center justify-between pt-5">
          <div className="flex items-center gap-2">
            <span className="live-dot inline-block h-2.5 w-2.5 rounded-full bg-[var(--accent)]" aria-hidden />
            <span className="text-sm font-bold tracking-[0.18em] text-[var(--accent)]">LIVE</span>
            <span className="text-sm font-medium text-[var(--dim)]">All channels</span>
          </div>
          <button
            type="button"
            aria-label="Refresh subscriber counts"
            onClick={() => refresh.mutate()}
            disabled={refresh.isPending}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)] disabled:opacity-50"
          >
            <svg
              viewBox="0 0 24 24"
              className={`h-5 w-5 ${refresh.isPending ? "spinning" : ""}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </button>
        </div>

        {/* Total */}
        <section className="pt-6 text-center" aria-label="Total subscribers">
          <p className="text-sm font-semibold tracking-wide text-[var(--dim)]">
            TOTAL SUBSCRIBERS · 4 CHANNELS
          </p>
          <p className="num mt-1 text-[88px] font-bold leading-none sm:text-[112px]">
            {total !== null ? formatCount(total) : "—"}
          </p>
          <p className="mt-2 text-sm text-[var(--dim)]">
            {data?.totalDelta !== null && data?.totalDelta !== undefined ? (
              <>
                <span className="font-bold text-[var(--green)]">{deltaText(data.totalDelta)}</span>
                {" · "}
              </>
            ) : null}
            {subs.isPending ? "YouTube se counts la raha hu…" : updatedLabel(data?.fetchedAt ?? null, now)}
          </p>
          <RefreshStatusLine
            status={data?.status}
            mutation={refresh}
            className="mt-1 text-xs text-[var(--dim)]"
          />
        </section>

        {/* Channels */}
        <section className="mt-8 flex flex-col gap-3" aria-label="Channels">
          {subs.isPending
            ? [0, 1, 2, 3].map((i) => (
                <div key={i} className="h-[104px] animate-pulse rounded-[var(--radius)] bg-[var(--surface)]" />
              ))
            : data?.channels.map((channel) => <ChannelRow key={channel.key} channel={channel} />)}
          {subs.isError && (
            <div className="rounded-[var(--radius)] bg-[var(--surface)] p-5 text-center">
              <p className="font-semibold">Counts load nahi hue</p>
              <p className="mt-1 text-sm text-[var(--dim)]">Network check karke dobara try karo.</p>
              <button
                type="button"
                onClick={() => subs.refetch()}
                className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-[var(--on-accent)]"
              >
                Dobara try karo
              </button>
            </div>
          )}
        </section>

        <p className="mt-8 text-center text-xs leading-relaxed text-[var(--dim)]">
          Counts YouTube ke public channel pages se aate hain aur app khula
          ho toh har 10 second me auto-refresh hote hain. 1,000 ke baad YouTube count short me dikhata
          hai (jaise 1.23K).
        </p>
      </main>
    </div>
  );
}

function ChannelRow({ channel }: { channel: Channel }) {
  const accent = ACCENTS[channel.key] ?? "var(--accent)";
  const milestone = channel.subsNumber !== null ? nextMilestone(channel.subsNumber) : null;
  const animated = useAnimatedNumber(channel.subsNumber);

  return (
    <a
      href={channel.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`${channel.title} on YouTube, ${channel.subsText ?? "unknown"} subscribers`}
      className="block rounded-[var(--radius)] bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]"
    >
      <div className="flex items-center gap-3.5">
        {channel.avatarUrl ? (
          <img
            src={channel.avatarUrl}
            alt=""
            className="h-12 w-12 shrink-0 rounded-full object-cover sm:h-14 sm:w-14"
            style={{ boxShadow: `0 0 0 2px ${accent}` }}
          />
        ) : (
          <span
            aria-hidden
            className="num flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-2xl font-bold text-white"
            style={{ backgroundColor: accent }}
          >
            {channel.title.charAt(0)}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-bold leading-tight sm:text-lg">{channel.title}</p>
          <p className="truncate text-sm text-[var(--dim)]">@{channel.handle}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="num text-4xl font-bold leading-none">
            {channel.subsText !== null && animated !== null && !/[KM]/.test(channel.subsText)
              ? formatCount(animated)
              : (channel.subsText ?? "—")}
          </p>
          <p className="mt-1 text-xs font-medium text-[var(--dim)]">
            subscribers
            {channel.delta !== null && (
              <>
                {" · "}
                <span className="font-bold text-[var(--green)]">{deltaText(channel.delta)}</span>
                {channel.deltaLabel ? ` ${channel.deltaLabel}` : ""}
              </>
            )}
          </p>
        </div>
      </div>

      {milestone && channel.subsNumber !== null && (
        <div className="mt-3.5">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-2)]"
            role="progressbar"
            aria-valuenow={Math.round(milestone.progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Progress to ${formatCount(milestone.next)} subscribers`}
          >
            <div
              className="h-full rounded-full transition-[width] duration-700"
              style={{ width: `${Math.max(2, milestone.progress * 100)}%`, backgroundColor: accent }}
            />
          </div>
          <p className="mt-1.5 flex justify-between text-xs text-[var(--dim)]">
            <span>
              <span className="font-bold text-[var(--text)]">{formatCount(milestone.remaining)} aur</span>
              {` → ${formatCount(milestone.next)} subs`}
            </span>
            {channel.videoCount !== null && <span>{formatCount(channel.videoCount)} videos</span>}
          </p>
        </div>
      )}
    </a>
  );
}

/** Counts up/down smoothly when the live number changes. */
function useAnimatedNumber(target: number | null): number | null {
  const [value, setValue] = useState<number | null>(target);
  const fromRef = useRef<number | null>(target);

  useEffect(() => {
    if (target === null) {
      setValue(null);
      fromRef.current = null;
      return;
    }
    const from = fromRef.current;
    if (from === null || from === target) {
      setValue(target);
      fromRef.current = target;
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setValue(target);
      fromRef.current = target;
      return;
    }
    const start = performance.now();
    const duration = 700;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setValue(Math.round(from + (target - from) * eased));
      if (p < 1) raf = requestAnimationFrame(tick);
      else fromRef.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  return value;
}
