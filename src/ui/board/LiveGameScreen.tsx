import type { ComponentProps } from "react";
import type { MatchReview } from "../../game/matches/review";
import { exportMatchReview } from "./exportMatchReview";
import { GameScreen } from "./GameScreen";
import { MatchReviewDialog } from "./MatchReviewDialog";
import {
  openMatchReview,
  reviewKey,
  useMatchReviewKey,
} from "./reviewNavigation";

/** 通常対戦の結果画面と、履歴を開いたときの再生画面を切り替える。 */
export function LiveGameScreen({
  review,
  reviewSaveError,
  ...props
}: Omit<ComponentProps<typeof GameScreen>, "replay" | "reviewActions"> & {
  review: MatchReview | null;
}) {
  const activeKey = useMatchReviewKey();
  const viewer = props.spectator ? "spectator" : props.seat;
  const finished =
    props.game.phase === "finished" &&
    review?.matchId === props.game.matchId &&
    review.viewer === viewer
      ? review
      : null;
  if (finished && activeKey === reviewKey(finished))
    return <MatchReviewDialog review={finished} saveError={reviewSaveError} />;
  return (
    <GameScreen
      {...props}
      reviewSaveError={finished ? reviewSaveError : undefined}
      reviewActions={
        finished && (
          <>
            <button onClick={() => openMatchReview(finished)}>
              対戦を振り返る
            </button>
            <button onClick={() => exportMatchReview(finished)}>
              ログをエクスポート
            </button>
          </>
        )
      }
    />
  );
}
