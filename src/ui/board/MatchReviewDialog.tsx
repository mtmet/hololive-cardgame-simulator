import {
  openMatchReview,
  returnFromMatchReview,
  reviewKey,
} from "./reviewNavigation";
import { useEffect, useRef } from "react";
import type { MatchReview } from "../../game/matches/review";
import { useModalFocus } from "../common/useModalFocus";
import { MatchReplayBoard } from "./MatchReplayBoard";
import { ErrorBoundary } from "../common/ErrorBoundary";
import "../../styles/match-review.css";

export function MatchReviewDialog({
  review,
  onClose,
  saveError,
}: {
  review: MatchReview;
  onClose?: () => void;
  saveError?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useModalFocus(dialog, { onEscape: returnFromMatchReview });
  // 部屋のリセットで結果画面から直接開いた場合も、戻る操作で元の画面へ戻す。
  useEffect(() => {
    openMatchReview(review);
    if (!onClose) return;
    const onBack = () => {
      if (window.history.state?.matchReview !== reviewKey(review)) onClose();
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [review, onClose]);
  return (
    <dialog
      ref={dialog}
      className="match-review"
      aria-label="対戦の振り返り"
      onCancel={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          returnFromMatchReview();
        }
      }}
    >
      <ErrorBoundary
        errorView={<p role="alert">この記録の盤面を表示できません。</p>}
      >
        <MatchReplayBoard review={review} />
      </ErrorBoundary>
      {saveError && <p role="alert">{saveError}</p>}
    </dialog>
  );
}
