import type { ApiResponse } from "./api";
import type { api } from "./api";

export type SubsData = ApiResponse<typeof api, "getSubs">;
export type Channel = SubsData["channels"][number];

export const ACCENTS: Record<string, string> = {
  gamer: "#ff8a00",
  marvel: "#ff2e3e",
  rahasya: "#14b8a6",
  stickman: "#a78bfa",
};

const MILESTONES = [
  10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000,
  250000, 500000, 1000000,
];

export interface Milestone {
  next: number;
  remaining: number;
  /** 0..1 progress from the previous milestone to the next. */
  progress: number;
}

export function nextMilestone(count: number): Milestone {
  const next = MILESTONES.find((m) => m > count) ?? count + 1000;
  const prev = [...MILESTONES].reverse().find((m) => m <= count) ?? 0;
  return {
    next,
    remaining: next - count,
    progress: Math.min(1, Math.max(0, (count - prev) / (next - prev))),
  };
}

export function formatCount(n: number): string {
  return n.toLocaleString("en-IN");
}

export function deltaText(delta: number): string {
  if (delta > 0) return `+${formatCount(delta)}`;
  if (delta < 0) return `−${formatCount(Math.abs(delta))}`;
  return "±0";
}

export function updatedLabel(iso: string | null, now: number): string {
  if (!iso) return "abhi tak check nahi hua";
  const seconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (seconds < 3) return "abhi update hua";
  if (seconds < 60) return `${seconds} sec pehle update hua`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min pehle update hua`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ghante pehle update hua`;
  return `${new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} ko update hua`;
}
