import { logEntriesAfter } from "../../game/engine/logging";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GameState, PlayerId } from "../../game/types";
import { sortHandForDisplay } from "../board/handDisplay";
import type { MulliganVisualHand } from "../board/types";
import type { DrawFlight } from "./drawFlights";
import {
  drawAnimationDuration,
  drawZoneSnapshot,
  drawnCardsSince,
  isPrivateDrawUid,
  MULLIGAN_BATCH_INTERVAL_MS,
  MULLIGAN_RETURN_START_MS,
  returnedHandsSince,
  type DrawZoneSnapshot,
} from "./drawAnimations";
import { planDrawFlights, scrollHandCardIntoView } from "./drawFlightPlan";
import { useAnimationClock } from "./animationClock";

/** 引き直し前の手札を戻している間の、どのドローバッチにも属さない空の手札 */
const HAND_RETURN_BATCH_INDEX = -1;

type HandCardPosition = { left: number; top: number };

const HAND_REFLOW_DURATION = 300;

const HAND_DRAW_REFLOW_DELAY = 360;

const HAND_DRAW_REFLOW_DURATION = 560;

export function useDrawAnimations({
  game,
  seat,
  spectator,
  replayMode,
  beforeReplayStep,
  captureActionRects,
}: {
  game: GameState;
  seat: PlayerId;
  spectator: boolean;
  replayMode: boolean;
  beforeReplayStep?: { current: ((next: GameState) => void) | null };
  captureActionRects: () => void;
}) {
  const clock = useAnimationClock();
  const [drawFlights, setDrawFlights] = useState<DrawFlight[]>([]);
  const [drawingUids, setDrawingUids] = useState<Set<string>>(new Set());
  const [visualHands, setVisualHands] = useState<
    [MulliganVisualHand | null, MulliganVisualHand | null]
  >([null, null]);
  const mulliganVisualHand = replayMode ? null : visualHands[seat];
  function setVisualHand(
    player: PlayerId,
    update:
      | MulliganVisualHand
      | ((current: MulliganVisualHand | null) => MulliganVisualHand | null),
  ) {
    setVisualHands((previous) => {
      const value =
        typeof update === "function" ? update(previous[player]) : update;
      if (value === previous[player]) return previous;
      return player === 0 ? [value, previous[1]] : [previous[0], value];
    });
  }
  const [deferredLogIds, setDeferredLogIds] = useState<Set<number>>(new Set());
  const previousDrawZonesRef = useRef<DrawZoneSnapshot | null>(null);
  const previousHandPositionsRef = useRef<Map<string, HandCardPosition>>(
    new Map(),
  );
  const handReflowAnimationsRef = useRef<Map<string, Animation>>(new Map());
  const drawingUidDeadlinesRef = useRef<Map<string, number>>(new Map());
  const replayHandOrigins = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    if (!beforeReplayStep) return;
    beforeReplayStep.current = (next) => {
      // 横スクロールの外から使われる手札は、演出の起点を記録する前に表示する。
      for (const player of [0, 1] as const) {
        const remaining = new Set(next.players[player].hand);
        const leaving = game.players[player].hand.filter(
          (uid) => !remaining.has(uid),
        );
        if (leaving.length !== 1) continue;
        const row = document.querySelector<HTMLElement>(
          `[data-replay-hand="${player}"] .replay-hand-cards`,
        );
        if (!row || row.scrollWidth <= row.clientWidth) continue;
        const card = row.querySelector<HTMLElement>(
          `[data-hand-uid="${CSS.escape(leaving[0])}"]`,
        );
        if (card) scrollHandCardIntoView(row, card, 0);
      }
      // カードの飛行座標は、山札が盤面の表示範囲に入った後に記録する。
      const draw = drawnCardsSince(drawZoneSnapshot(game), next)[0];
      if (draw) {
        const pile = document.querySelector<HTMLElement>(
          `.board[data-player="${draw.player}"] [data-zone="deck"]`,
        );
        const boards = pile?.closest<HTMLElement>(".boards");
        if (pile && boards) {
          const rect = pile.getBoundingClientRect(),
            visible = boards.getBoundingClientRect();
          if (rect.top < visible.top || rect.bottom > visible.bottom)
            boards.scrollTop += rect.top - visible.top - 6;
        }
      }
      captureActionRects();
      replayHandOrigins.current = new Map(
        Array.from(
          document.querySelectorAll<HTMLElement>(
            "[data-replay-hand] [data-hand-uid]",
          ),
          (el) => [el.dataset.handUid!, el.getBoundingClientRect()],
        ),
      );
    };
    return () => {
      beforeReplayStep.current = null;
    };
  }, [beforeReplayStep, captureActionRects, game]);
  const displayedHand = mulliganVisualHand?.uids ?? game.players[seat].hand;
  const sortedHand = useMemo(
    () =>
      spectator
        ? []
        : mulliganVisualHand?.uids.some(isPrivateDrawUid)
          ? [...displayedHand]
          : sortHandForDisplay(displayedHand, game.uidToCard),
    [spectator, displayedHand, game.uidToCard, mulliganVisualHand],
  );
  const drawMotionEnabled =
    typeof window !== "undefined" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const previousDrawZones = previousDrawZonesRef.current;
  const newlyDrawn =
    drawMotionEnabled && previousDrawZones
      ? drawnCardsSince(previousDrawZones, game)
      : [];
  const newlyReturnedHand = previousDrawZones
    ? returnedHandsSince(previousDrawZones, newlyDrawn)
    : [];
  const pendingDrawUids = new Set(drawingUids);
  for (const uid of mulliganVisualHand?.hiddenUids ?? [])
    pendingDrawUids.add(uid);
  const enteringDrawUids = new Set<string>();
  if (drawMotionEnabled)
    for (const { player, uid } of newlyDrawn)
      if (replayMode || (!spectator && player === seat)) {
        pendingDrawUids.add(uid);
        enteringDrawUids.add(uid);
      }
  const handLayoutKey = sortedHand.join("|");
  const drawDuration = drawAnimationDuration(newlyDrawn, newlyReturnedHand);
  useLayoutEffect(() => {
    const previous = previousDrawZonesRef.current;
    const snapshot = drawZoneSnapshot(game);
    previousDrawZonesRef.current = snapshot;
    if (!previous || !drawMotionEnabled) return;

    if (!newlyDrawn.length) return;
    const {
      flights,
      handBounds,
      mulliganBatches,
      visibleBatches,
      sortedBatchHands,
      handReturnLead,
    } = planDrawFlights({
      game,
      previous,
      drawn: newlyDrawn,
      returnedHand: newlyReturnedHand,
      sortedHand,
      seat,
      spectator,
      replayMode,
      handOrigins: replayHandOrigins.current,
    });
    if (flights.length === 0) {
      // 前回状態から導出した一時的な非表示を解除するため再描画する。
      setDrawingUids((current) => new Set(current));
      return;
    }

    // 戻す演出の間、手札は空になっている。飛んでいるカードと二重に見せない。
    if (handReturnLead > 0) {
      for (const player of new Set(
        visibleBatches.map((batch) => batch.player),
      )) {
        const uids = replayMode ? previous.players[player].hand : [];
        setVisualHand(player, {
          rev: game.rev,
          batchIndex: HAND_RETURN_BATCH_INDEX,
          uids,
          hiddenUids: new Set(uids),
        });
      }
    }

    for (const batch of visibleBatches) {
      const sortedUids = sortedBatchHands.get(batch.batchIndex) ?? batch.uids;
      const showBatch = () => {
        if (replayMode && previousDrawZonesRef.current !== snapshot) return;
        setVisualHand(batch.player, {
          rev: game.rev,
          batchIndex: batch.batchIndex,
          uids: sortedUids,
          hiddenUids: new Set(sortedUids),
        });
      };
      const delay =
        handReturnLead + batch.batchIndex * MULLIGAN_BATCH_INTERVAL_MS;
      if (delay === 0) showBatch();
      else clock.after(showBatch, delay);
    }

    for (const player of [0, 1] as const) {
      const finalOwnBatch = visibleBatches
        .filter((batch) => batch.player === player)
        .at(-1);
      if (!finalOwnBatch) continue;
      const clearDelay =
        handReturnLead +
        finalOwnBatch.batchIndex * MULLIGAN_BATCH_INTERVAL_MS +
        MULLIGAN_RETURN_START_MS;
      clock.after(() => {
        setVisualHand(player, (current) =>
          current?.rev === game.rev &&
          current.batchIndex === finalOwnBatch.batchIndex
            ? null
            : current,
        );
      }, clearDelay);
    }

    const logRevealSchedule = new Map<number, number>();
    const redrawLogIds = new Set<number>();
    for (const batch of mulliganBatches) {
      if (batch.logId === undefined) continue;
      redrawLogIds.add(batch.logId);
      const delay =
        handReturnLead + batch.batchIndex * MULLIGAN_BATCH_INTERVAL_MS;
      if (delay > 0) logRevealSchedule.set(batch.logId, delay);
    }
    for (const entry of logEntriesAfter(game.log, previous.lastLogId))
      if (!redrawLogIds.has(entry.id))
        logRevealSchedule.set(entry.id, drawDuration);
    if (logRevealSchedule.size > 0) {
      setDeferredLogIds((current) => {
        const next = new Set(current);
        for (const logId of logRevealSchedule.keys()) next.add(logId);
        return next;
      });
      for (const [logId, delay] of logRevealSchedule) {
        clock.after(() => {
          setDeferredLogIds((current) => {
            const next = new Set(current);
            next.delete(logId);
            return next;
          });
        }, delay);
      }
    }

    // 横スクロールの外にある手札の座標は、画面上では隣の席と重なる。
    // 到着順はすべてのカードで保持し、表示中のスロットだけに演出を描く。
    const visibleFlights = flights.filter((flight) => {
      const bounds = handBounds.get(flight.player);
      if (!bounds) return true;
      const left = flight.kind === "draw" ? flight.endX : flight.startX;
      return left >= bounds.left - 1 && left + flight.width <= bounds.right + 1;
    });
    setDrawFlights((current) => [...current, ...visibleFlights]);
    setDrawingUids((current) => {
      const next = new Set(current);
      for (const flight of flights)
        if (flight.own && !flight.redraw) next.add(flight.uid);
      return next;
    });

    const now = clock.now();
    for (const flight of flights) {
      if (!flight.own || flight.redraw) continue;
      const deadline = now + flight.removeDelay;
      const currentDeadline =
        drawingUidDeadlinesRef.current.get(flight.uid) ?? 0;
      drawingUidDeadlinesRef.current.set(
        flight.uid,
        Math.max(currentDeadline, deadline),
      );
    }

    for (const flight of flights) {
      const deadline = now + flight.removeDelay;
      clock.after(() => {
        setDrawFlights((current) =>
          current.filter((item) => item.id !== flight.id),
        );
        if (flight.own && flight.redraw && flight.kind === "draw")
          setVisualHand(flight.player, (current) => {
            if (
              !current ||
              current.rev !== game.rev ||
              current.batchIndex !== flight.batchIndex
            )
              return current;
            const hiddenUids = new Set(current.hiddenUids);
            hiddenUids.delete(flight.uid);
            return { ...current, hiddenUids };
          });
        if (
          flight.own &&
          !flight.redraw &&
          drawingUidDeadlinesRef.current.get(flight.uid) === deadline
        ) {
          drawingUidDeadlinesRef.current.delete(flight.uid);
          setDrawingUids((current) => {
            const next = new Set(current);
            next.delete(flight.uid);
            return next;
          });
        }
      }, flight.removeDelay);

      if (flight.own && flight.redraw && flight.kind === "return") {
        clock.after(() => {
          setVisualHand(flight.player, (current) => {
            if (
              !current ||
              current.rev !== game.rev ||
              current.batchIndex !== flight.batchIndex
            )
              return current;
            const hiddenUids = new Set(current.hiddenUids);
            hiddenUids.add(flight.uid);
            return { ...current, hiddenUids };
          });
        }, flight.delay);
      }
    }
  }, [drawMotionEnabled, game.rev, seat]);

  useLayoutEffect(() => {
    const handCards = document.querySelector<HTMLElement>(".hand-cards");
    if (!handCards) return;

    const elements = new Map<string, HTMLElement>();
    const nextPositions = new Map<string, HandCardPosition>();
    for (const element of handCards.querySelectorAll<HTMLElement>(
      "[data-hand-uid]",
    )) {
      const uid = element.dataset.handUid;
      if (!uid) continue;
      elements.set(uid, element);
      nextPositions.set(uid, {
        left: element.offsetLeft,
        top: element.offsetTop,
      });
    }

    const previousPositions = previousHandPositionsRef.current;
    previousHandPositionsRef.current = nextPositions;
    for (const animation of handReflowAnimationsRef.current.values())
      animation.cancel();
    handReflowAnimationsRef.current.clear();
    if (!drawMotionEnabled || previousPositions.size === 0) return;

    const animateDrawEntry = enteringDrawUids.size > 0;
    for (const [uid, next] of nextPositions) {
      const previous = previousPositions.get(uid);
      const element = elements.get(uid);
      if (!previous || !element) continue;
      const deltaX = previous.left - next.left;
      const deltaY = previous.top - next.top;
      if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) continue;

      const animation = element.animate(
        [
          { transform: `translate3d(${deltaX}px, ${deltaY}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ],
        {
          duration: animateDrawEntry
            ? HAND_DRAW_REFLOW_DURATION
            : HAND_REFLOW_DURATION,
          delay: animateDrawEntry ? HAND_DRAW_REFLOW_DELAY : 0,
          easing: "cubic-bezier(0.22, 0.82, 0.26, 1)",
          fill: animateDrawEntry ? "backwards" : "none",
        },
      );
      handReflowAnimationsRef.current.set(uid, animation);
    }
  }, [drawMotionEnabled, handLayoutKey]);

  useEffect(
    () => () => {
      drawingUidDeadlinesRef.current.clear();
      for (const animation of handReflowAnimationsRef.current.values())
        animation.cancel();
      handReflowAnimationsRef.current.clear();
    },
    [],
  );

  const drawAnimating = !!(
    drawFlights.length ||
    drawingUids.size ||
    deferredLogIds.size ||
    visualHands.some((hand) => hand?.rev === game.rev)
  );
  return {
    drawFlights,
    drawAnimating,
    deferredLogIds,
    sortedHand,
    mulliganVisualHand,
    visualHands,
    pendingDrawUids,
    drawDuration,
  };
}
