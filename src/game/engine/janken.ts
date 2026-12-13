import type { JankenHand } from "../types";

export const JANKEN_HANDS = ["rock", "scissors", "paper"] as const;
export const JANKEN_LABELS: Record<JankenHand, string> = {
  rock: "グー",
  scissors: "チョキ",
  paper: "パー",
};

const beats: Record<JankenHand, JankenHand> = {
  rock: "scissors",
  scissors: "paper",
  paper: "rock",
};

export function jankenOutcome(first: JankenHand, second: JankenHand) {
  if (first === second) return "tie";
  return beats[first] === second ? "win" : "loss";
}

// 両者が出し終えた公開ログだけを演出に使う。ログ再生も同じ形式を読む。
const revealMarker = ": じゃんけん → ";
function handPairText(first: JankenHand, second: JankenHand) {
  return `自分【${JANKEN_LABELS[first]}】 相手【${JANKEN_LABELS[second]}】${first === second ? " (あいこ)" : ""}`;
}

export function jankenRevealText(
  label: string,
  first: JankenHand,
  second: JankenHand,
) {
  return label + revealMarker + handPairText(first, second);
}

const publicHands = new Map(
  JANKEN_HANDS.flatMap((first) =>
    JANKEN_HANDS.map(
      (second) => [handPairText(first, second), { first, second }] as const,
    ),
  ),
);

export function readJankenReveal(text: string) {
  const marker = text.lastIndexOf(revealMarker);
  if (marker < 0) return null;
  const hands = publicHands.get(text.slice(marker + revealMarker.length));
  return hands ? { label: text.slice(0, marker), ...hands } : null;
}
