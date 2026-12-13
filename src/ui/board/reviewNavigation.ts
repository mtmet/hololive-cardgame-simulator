import { useSyncExternalStore } from "react";
import type { MatchReview } from "../../game/matches/review";

type ReviewIdentity = Pick<MatchReview, "matchId" | "viewer">;
export const reviewKey = (review: ReviewIdentity) =>
  `${review.matchId}/${review.viewer}`;
const currentKey = (): string | null =>
  window.history.state?.matchReview ?? null;
const changed = "matchreviewchange";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(changed, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(changed, listener);
  };
}
export const useMatchReviewKey = () =>
  useSyncExternalStore(subscribe, currentKey);
export function openMatchReview(review: ReviewIdentity) {
  const key = reviewKey(review);
  if (currentKey() === key) return;
  window.history.pushState({ ...window.history.state, matchReview: key }, "");
  window.dispatchEvent(new Event(changed));
}
export function returnFromMatchReview() {
  window.history.back();
}
