import {
  AnimationTimeScale,
  useReplayAnimationRate,
} from "../effects/animationClock";
import type { GameState } from "../../game/types";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  drawAnimationDuration,
  drawZoneSnapshot,
  drawnCardsSince,
  returnedHandsSince,
} from "../effects/drawAnimations";
import { replayChoiceAt, replayPositions } from "../../game/engine/replay";
import type { MatchReview } from "../../game/matches/review";
import { GameScreen } from "./GameScreen";
import type { SidebarSize } from "./GameSidebar";
import { exportMatchReview } from "./exportMatchReview";
import { returnFromMatchReview } from "./reviewNavigation";
import { useCompactGameLayout } from "./useCompactGameLayout";
import { CloseIcon } from "../cards/CardPreviewButton";
import { useModalFocus } from "../common/useModalFocus";
import {
  CardImageLoading,
  useImagePreloadGate,
} from "../cards/CardImagePreload";
import { replayImageUrls } from "../cards/imagePreload";

const playbackIcons = {
  previous: "M5 5h2v14H5zm13 0v14l-10-7z",
  play: "M7 4v16l13-8z",
  pause: "M6 5h4v14H6zm8 0h4v14h-4z",
  next: "M17 5h2v14h-2zM6 5l10 7-10 7z",
  restart: "M12 5a7 7 0 1 1-6.7 9h2.2A5 5 0 1 0 12 7v4L5 6l7-5z",
};

function PlaybackButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: keyof typeof playbackIcons;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="replay-transport"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={playbackIcons[icon]} />
      </svg>
    </button>
  );
}

export function MatchReplayBoard({ review }: { review: MatchReview }) {
  const positions = useMemo(
    () => replayPositions(review.replay),
    [review.replay],
  );
  const urls = useMemo(() => replayImageUrls(positions), [positions]);
  const { ready, ...loading } = useImagePreloadGate(urls);
  if (!ready) return <CardImageLoading {...loading} />;
  return <ReplayPlayer review={review} positions={positions} />;
}

function ReplayMenu({
  onClose,
  onOpenLog,
  onExport,
}: {
  onClose: () => void;
  onOpenLog: () => void;
  onExport: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, { onEscape: onClose });
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        !ref.current?.contains(target) &&
        !target.closest('[aria-controls="replay-mobile-menu"]')
      )
        onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal
      aria-label="再生メニュー"
      id="replay-mobile-menu"
      className="replay-mobile-menu"
    >
      <button
        type="button"
        className="game-icon-button"
        aria-label="メニューを閉じる"
        title="閉じる"
        onClick={onClose}
      >
        <CloseIcon />
      </button>
      <button
        type="button"
        onClick={() => {
          onClose();
          onOpenLog();
        }}
      >
        ログを見る
      </button>
      <button
        type="button"
        onClick={() => {
          onClose();
          onExport();
        }}
      >
        ログをエクスポート
      </button>
    </div>
  );
}

function ReplayPlayer({
  review,
  positions,
}: {
  review: MatchReview;
  positions: GameState[];
}) {
  const compact = useCompactGameLayout();
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const openLog = useRef<(() => void) | null>(null);
  const beforeStep = useRef<((next: GameState) => void) | null>(null);
  const sidebarSize = useRef<SidebarSize | null>(null);
  useEffect(() => {
    if (!compact) setMenuOpen(false);
  }, [compact]);
  const timeline = useMemo(() => {
    const log = positions.flatMap((s) => s.log);
    let end = 0;
    const ends = positions.map((s) => (end += s.log.length));
    const turns = positions.flatMap((s, i) =>
      i === 0 || positions[i - 1].turn !== s.turn
        ? [{ turn: s.turn, index: i }]
        : [],
    );
    return { log, ends, turns };
  }, [positions]);
  const [index, setIndex] = useState(0),
    [autoSpeed, setAutoSpeed] = useState<number | null>(null),
    [animating, setAnimating] = useState(false),
    [autoStepDue, setAutoStepDue] = useState(false),
    [speed, setSpeed] = useState(1),
    [epoch, setEpoch] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const last = positions.length - 1;
  const playing = autoSpeed !== null && index < last;
  // 最終手の演出も自動再生時の倍率で完走する。手動で送るときは等速に戻す。
  const timeScale = 1 / (autoSpeed ?? 1);
  useReplayAnimationRate(root, timeScale);
  const game = useMemo(
    () => ({
      ...positions[index],
      log: timeline.log.slice(0, timeline.ends[index]),
    }),
    [timeline, positions, index],
  );
  const stepTime = useMemo(() => {
    const prompt = game.prompts[0];
    const base =
      prompt && "duration" in prompt ? Math.max(850, prompt.duration) : 1100;
    if (
      index === 0 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return base;
    const previous = drawZoneSnapshot(positions[index - 1]);
    previous.lastLogId = timeline.log[timeline.ends[index - 1] - 1]?.id ?? 0;
    const draws = drawnCardsSince(previous, positions[index]);
    return Math.max(
      base,
      drawAnimationDuration(draws, returnedHandsSince(previous, draws)),
    );
  }, [game, index, timeline, positions]);
  function pause() {
    setAutoSpeed(null);
    setAutoStepDue(false);
  }
  const moveTo = useCallback(
    (to: number) => {
      if (index === to) return;
      if (to === index + 1) beforeStep.current?.(positions[to]);
      else setEpoch((n) => n + 1);
      setIndex(to);
    },
    [index, positions],
  );
  function seek(to: number) {
    pause();
    moveTo(to);
  }
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(
      () => setAutoStepDue(true),
      timeScale * stepTime,
    );
    return () => window.clearTimeout(timer);
  }, [playing, index, stepTime, timeScale]);
  useLayoutEffect(() => {
    if (!playing || !autoStepDue || animating || index >= last) return;
    let cancelled = false;
    async function advance() {
      // エールの合体やカードの反転など、盤面で直接再生する演出の完了も待つ。
      const board = root.current?.querySelector(".game-screen");
      while (board && !cancelled) {
        const motions = board
          .getAnimations({ subtree: true })
          .filter(
            (animation) =>
              animation.playState === "running" &&
              !(animation instanceof CSSTransition) &&
              Number.isFinite(animation.effect?.getComputedTiming().endTime),
          );
        if (motions.length === 0) break;
        await Promise.allSettled(
          motions.map((animation) => animation.finished),
        );
      }
      if (cancelled) return;
      setAutoStepDue(false);
      moveTo(index + 1);
    }
    void advance();
    return () => {
      cancelled = true;
    };
  }, [playing, autoStepDue, animating, index, last, moveTo]);
  return (
    <div className="replay-player" ref={root}>
      <div className="replay-controls" aria-label="盤面の再生操作">
        <PlaybackButton
          icon="previous"
          label="前の手"
          onClick={() => seek(index - 1)}
          disabled={index === 0}
        />
        <PlaybackButton
          icon={playing ? "pause" : index === last ? "restart" : "play"}
          label={
            playing ? "一時停止" : index === last ? "最初から再生" : "再生"
          }
          disabled={last === 0}
          onClick={() => {
            if (playing) return pause();
            if (index === last) seek(0);
            setAutoSpeed(speed);
          }}
        />
        <PlaybackButton
          icon="next"
          label="次の手"
          onClick={() => seek(index + 1)}
          disabled={index === last}
        />
        <select
          aria-label="再生速度"
          value={speed}
          onChange={(e) => {
            const selected = Number(e.target.value);
            setAutoStepDue(false);
            setSpeed(selected);
            if (playing) setAutoSpeed(selected);
          }}
        >
          {[0.5, 1, 2, 4].map((n) => (
            <option key={n} value={n}>
              {n}倍速
            </option>
          ))}
        </select>
        <select
          aria-label="移動するターン"
          value={game.turn}
          onChange={(e) =>
            seek(
              timeline.turns.find((t) => t.turn === Number(e.target.value))!
                .index,
            )
          }
        >
          {timeline.turns.map((t) => (
            <option key={t.turn} value={t.turn}>
              {t.turn === 0 ? "対戦準備" : `ターン ${t.turn}`}
            </option>
          ))}
        </select>
        <div className="replay-track">
          <label className="replay-seek">
            {index} / {last} 手
            <input
              aria-label="再生位置"
              type="range"
              min={0}
              max={last}
              value={index}
              onChange={(e) => seek(Number(e.target.value))}
            />
          </label>
        </div>
        {compact ? (
          <button
            type="button"
            className="replay-menu-button"
            aria-label="メニュー"
            title="メニュー"
            aria-expanded={menuOpen}
            aria-controls="replay-mobile-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h16v2H4z" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className="replay-export"
            onClick={() => exportMatchReview(review)}
          >
            ログをエクスポート
          </button>
        )}
        <button
          type="button"
          className="replay-back"
          onClick={returnFromMatchReview}
        >
          戻る
        </button>
        {compact && menuOpen && (
          <ReplayMenu
            onClose={closeMenu}
            onOpenLog={() => openLog.current?.()}
            onExport={() => exportMatchReview(review)}
          />
        )}
      </div>
      <AnimationTimeScale.Provider value={timeScale}>
        <GameScreen
          key={epoch}
          game={game}
          seat={review.viewer === 1 ? 1 : 0}
          spectator
          replay={{
            beforeStep,
            choiceAt: (promptIndex) =>
              replayChoiceAt(review.replay, positions, index, promptIndex),
            pause,
            openLog,
            onMotionChange: setAnimating,
            sidebarSize,
          }}
          sendAction={() => {}}
          onExit={() => {}}
        />
      </AnimationTimeScale.Provider>
    </div>
  );
}
