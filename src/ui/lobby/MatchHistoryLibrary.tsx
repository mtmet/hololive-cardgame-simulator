import {
  openMatchReview,
  returnFromMatchReview,
  reviewKey,
  useMatchReviewKey,
} from "../board/reviewNavigation";
import { useEffect, useRef, useState } from "react";
import { parseMatchReview, type MatchReview } from "../../game/matches/review";
import {
  listMatchReviews,
  loadMatchReview,
  saveMatchReview,
  type ReviewSummary,
} from "../../game/matches/reviewStorage";
import { MatchReviewDialog } from "../board/MatchReviewDialog";
import { Icon } from "../common/Brand";
import "../../styles/match-history.css";

const PAGE_SIZE = 12;
const outcomeLabels = {
  win: "勝利",
  loss: "敗北",
  draw: "引き分け",
  spectator: "観戦",
};
const matchDateTime = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function outcomeForViewer({ viewer, winner }: ReviewSummary) {
  if (viewer === "spectator") return "spectator";
  if (winner === null) return "draw";
  return viewer === winner ? "win" : "loss";
}

function MatchHistoryEntry({
  row,
  onOpen,
  disabled,
}: {
  row: ReviewSummary;
  onOpen: () => void;
  disabled: boolean;
}) {
  const { viewer, winner, players } = row;
  const result = winner === null ? "引き分け" : players[winner] + "の勝利";
  const outcome = outcomeForViewer(row);
  const firstSeat = viewer === 1 ? 1 : 0;
  return (
    <li>
      <button className="history-entry" onClick={onOpen} disabled={disabled}>
        <span className="history-players">
          <strong>{players[firstSeat]}</strong>
          <span className="history-vs">vs</span>
          <strong>{players[1 - firstSeat]}</strong>
        </span>
        <span className="history-details">
          <time dateTime={new Date(row.startedAt).toISOString()}>
            {matchDateTime.format(row.startedAt)}
          </time>
          {outcome !== "draw" && <span>{result}</span>}
        </span>
        <span className={`history-outcome history-outcome-${outcome}`}>
          {outcomeLabels[outcome]}
        </span>
        <span className="history-replay">
          <Icon name="play" />
          <span>振り返る</span>
        </span>
      </button>
    </li>
  );
}

export function MatchHistoryLibrary() {
  const [summaries, setSummaries] = useState<ReviewSummary[]>([]);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const activeKey = useMatchReviewKey();
  const [notice, setNotice] = useState("");
  const [review, setReview] = useState<MatchReview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    const refresh = () =>
      listMatchReviews()
        .then((rows) => {
          if (active) setSummaries(rows);
        })
        .catch(() => {
          if (active) setError("この端末の対戦履歴を読み込めません。");
        });
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);
  async function importFile(file: File) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const imported = parseMatchReview(await file.text());
      await saveMatchReview(imported).catch(() => {
        throw new Error("この端末の対戦履歴に保存できませんでした。");
      });
      setSummaries(await listMatchReviews());
      setNotice("対戦ログを履歴に読み込みました。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "ファイルを読み込めません。");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const row = summaries.find((item) => reviewKey(item) === activeKey);
    if (!row || (review && reviewKey(review) === activeKey)) return;
    let active = true;
    loadMatchReview([row.matchId, row.viewer])
      .then((value) => {
        if (active) setReview(value);
      })
      .catch(() => {
        if (active) {
          setError("対戦履歴を読み込めません。");
          returnFromMatchReview();
        }
      });
    return () => {
      active = false;
    };
  }, [activeKey, summaries, review]);
  return (
    <section
      id="history"
      className="match-library"
      aria-labelledby="history-title"
    >
      <div className="history-heading">
        <h2 id="history-title">対戦履歴</h2>
        <span className="history-count">{summaries.length}件</span>
        <button
          type="button"
          className="home-import"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <Icon name="upload" />
          ログをインポート
        </button>
        <input
          ref={fileInput}
          aria-label="対戦ログファイル"
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void importFile(file);
          }}
        />
      </div>
      {notice && (
        <p className="history-message" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="history-message" role="alert">
          {error}
        </p>
      )}
      {summaries.length > 0 ? (
        <div className="history-list">
          <ul className="history-matches">
            {summaries.slice(0, visibleCount).map((row) => (
              <MatchHistoryEntry
                key={reviewKey(row)}
                row={row}
                disabled={busy}
                onOpen={() => {
                  setError("");
                  openMatchReview(row);
                }}
              />
            ))}
          </ul>
          {visibleCount < summaries.length && (
            <button
              className="history-more"
              onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
            >
              もっと見る（残り{summaries.length - visibleCount}件）
            </button>
          )}
        </div>
      ) : (
        <div className="history-empty">
          <strong>まだ履歴はありません</strong>
          <p>対戦が終わると、ここで振り返れます。</p>
        </div>
      )}
      {review && activeKey === reviewKey(review) && (
        <MatchReviewDialog review={review} />
      )}
    </section>
  );
}
