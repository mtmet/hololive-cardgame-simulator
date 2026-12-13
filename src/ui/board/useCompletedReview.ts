import { useCallback, useRef, useState } from "react";
import {
  finishMatchReview,
  type MatchReview,
  type ReviewViewer,
} from "../../game/matches/review";
import { saveMatchReview } from "../../game/matches/reviewStorage";
import type { GameState } from "../../game/types";

export function useCompletedReview() {
  const current = useRef<MatchReview | null>(null);
  const [review, setReview] = useState<MatchReview | null>(null);
  const [saveError, setError] = useState("");
  const record = useCallback((game: GameState, viewer: ReviewViewer) => {
    if (
      game.phase !== "finished" ||
      !game.replay ||
      (current.current?.matchId === game.matchId &&
        current.current.viewer === viewer)
    )
      return;
    const finished = finishMatchReview(game, viewer);
    current.current = finished;
    setReview(finished);
    setError("");
    void saveMatchReview(finished).catch(() => {
      if (current.current === finished)
        setError(
          "対戦履歴をこのブラウザーに保存できませんでした。ログをエクスポートして保存してください。",
        );
    });
  }, []);
  const clear = useCallback(() => {
    current.current = null;
    setReview(null);
    setError("");
  }, []);
  return { review, saveError, record, clear };
}
