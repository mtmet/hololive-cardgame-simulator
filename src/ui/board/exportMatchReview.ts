import type { MatchReview } from "../../game/matches/review";
import { downloadJson } from "../common/downloadJson";

export function exportMatchReview(review: MatchReview) {
  const date = new Date(review.startedAt).toISOString().slice(0, 10);
  downloadJson(
    `hololive-match-${date}-${review.matchId}-${review.viewer}.json`,
    JSON.stringify(review, null, 2),
  );
}
