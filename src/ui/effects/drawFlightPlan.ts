import type { GameState, PlayerId } from "../../game/types";
import { sortHandForDisplay } from "../board/handDisplay";
import { deckFlightGeometry, type DrawFlight } from "./drawFlights";
import { pileRect } from "./pileGeometry";
import type {
  DrawnCard,
  DrawZoneSnapshot,
  ReturnedHandCard,
} from "./drawAnimations";
import {
  isPrivateDrawUid,
  mulliganHandReturnLead,
  mulliganDrawBatches,
  MULLIGAN_RETURN_STAGGER_MS,
  MULLIGAN_RETURN_DURATION_MS,
  DRAW_FLIGHT_REMOVE_BUFFER_MS,
  MULLIGAN_BATCH_INTERVAL_MS,
  DRAW_CARD_STAGGER_MS,
  drawAnimationCardId,
  drawAnimationArtworkKey,
  DRAW_FLIGHT_DURATION,
  MULLIGAN_RETURN_START_MS,
} from "../effects/drawAnimations";

export function scrollHandCardIntoView(
  container: HTMLElement,
  item: HTMLElement,
  inset = 8,
) {
  const bounds = container.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  if (rect.left < bounds.left + inset)
    container.scrollLeft -= bounds.left + inset - rect.left;
  else if (rect.right > bounds.right - inset)
    container.scrollLeft += rect.right - (bounds.right - inset);
}

export function planDrawFlights({
  game,
  previous,
  drawn,
  returnedHand,
  sortedHand,
  seat,
  spectator,
  replayMode,
  handOrigins,
}: {
  game: GameState;
  previous: DrawZoneSnapshot;
  drawn: DrawnCard[];
  returnedHand: ReturnedHandCard[];
  sortedHand: readonly string[];
  seat: PlayerId;
  spectator: boolean;
  replayMode: boolean;
  handOrigins: ReadonlyMap<string, DOMRect>;
}) {
  const handReturnLead = mulliganHandReturnLead(returnedHand);
  // 手札は表示順に並べて描いている。戻していくカードも、直前まで自分が
  // 置かれていたスロットから飛ばすため同じ並びへそろえる。
  const handReturnSlots = new Map<string, number>();
  const handVisible = (player: PlayerId) =>
    replayMode || (!spectator && player === seat);
  for (const player of [0, 1] as const) {
    if (!handVisible(player)) continue;
    const prior = previous.players[player];
    if (!prior.hand.every((uid) => prior.handCardIds[uid])) continue;
    sortHandForDisplay(prior.hand, prior.handCardIds).forEach((uid, slot) =>
      handReturnSlots.set(uid, slot),
    );
  }
  const mulliganBatches = mulliganDrawBatches(drawn);
  const visibleBatches = mulliganBatches.filter(({ player }) =>
    handVisible(player),
  );
  const sortedBatchHands = new Map(
    visibleBatches.map((batch) => [
      batch.batchIndex,
      batch.uids.some(isPrivateDrawUid)
        ? batch.uids
        : sortHandForDisplay(batch.uids, game.uidToCard),
    ]),
  );

  const handBounds = new Map<PlayerId, DOMRect>();
  const handSlotRects = ([0, 1] as const).map((player) => {
    if (!handVisible(player)) return [];
    const hand = document.querySelector<HTMLElement>(
      replayMode
        ? `[data-replay-hand="${player}"] .replay-hand-cards`
        : ".hand-cards",
    );
    if (!hand) return [];
    if (replayMode) handBounds.set(player, hand.getBoundingClientRect());
    const last = drawn.filter((card) => card.player === player).at(-1);
    const lastCard =
      last &&
      [...hand.querySelectorAll<HTMLElement>("[data-hand-uid]")].find(
        (el) => el.dataset.handUid === last.uid,
      );
    if (lastCard && (!replayMode || !last.redraw))
      scrollHandCardIntoView(hand, lastCard);
    return [...hand.querySelectorAll<HTMLElement>("[data-hand-uid]")].map(
      (el) => el.getBoundingClientRect(),
    );
  });

  const sources = ([0, 1] as const).map((player) => ({
    deck: pileRect(player, "deck"),
    board: document
      .querySelector<HTMLElement>(`.board[data-player="${player}"]`)
      ?.getBoundingClientRect(),
  }));
  const handSlotRect = (player: PlayerId, index: number) =>
    handSlotRects[player][index];
  // 引き直し前から持っていた手札を、最初のドローより先に山札へ戻す。
  // 戻した後の状態にはカードが残らないため、座標は同数の現手札スロットを使う。
  const handReturnFlights = returnedHand.flatMap<DrawFlight>(
    ({ player, uid, cardId, artworkKey, cardIndex }, index) => {
      const { deck: source, board } = sources[player];
      if (!source) return [];

      const own = handVisible(player);
      const slotIndex = handReturnSlots.get(uid) ?? cardIndex;
      const geometry = deckFlightGeometry(
        source,
        board,
        handOrigins.get(uid) ??
          (own ? handSlotRect(player, slotIndex) : undefined),
        own,
      );
      const delay = slotIndex * MULLIGAN_RETURN_STAGGER_MS;
      return [
        {
          id: `${game.rev}-${player}-${uid}-${index}-hand-return`,
          kind: "handReturn",
          uid,
          cardId: own ? cardId : undefined,
          artworkKey: own ? artworkKey : undefined,
          player,
          own,
          redraw: true,
          batchIndex: -1,
          startX: geometry.handX,
          startY: geometry.handY,
          controlX:
            geometry.handX +
            (geometry.deckX - geometry.handX) * 0.48 +
            (own ? 18 : -18),
          controlY: geometry.controlY,
          endX: geometry.deckX,
          endY: geometry.deckY,
          width: geometry.width,
          height: geometry.height,
          duration: MULLIGAN_RETURN_DURATION_MS,
          delay,
          removeDelay:
            delay + MULLIGAN_RETURN_DURATION_MS + DRAW_FLIGHT_REMOVE_BUFFER_MS,
        },
      ];
    },
  );

  const batchFlights = drawn.flatMap<DrawFlight>(
    ({ player, uid, batchIndex, cardIndex, redraw }, index) => {
      const { deck: source, board } = sources[player];
      if (!source) return [];

      const own = handVisible(player);
      const finalRedrawBatch =
        redraw &&
        !drawn.some(
          (card) =>
            card.redraw &&
            card.player === player &&
            card.batchIndex > batchIndex,
        );
      const sortedBatchHand = sortedBatchHands.get(batchIndex);
      const currentHandIndex = redraw
        ? (sortedBatchHand?.indexOf(uid) ?? -1)
        : sortedHand.indexOf(uid);
      const targetSlotIndex =
        currentHandIndex >= 0 ? currentHandIndex : cardIndex;
      const batchStart =
        handReturnLead + batchIndex * MULLIGAN_BATCH_INTERVAL_MS;
      const delay = batchStart + cardIndex * DRAW_CARD_STAGGER_MS;
      const handCard =
        own && !redraw
          ? document.querySelector<HTMLElement>(`[data-hand-uid="${uid}"]`)
          : null;
      const {
        deckX: startX,
        deckY: startY,
        handX: endX,
        handY: endY,
        controlY,
        width,
        height,
      } = deckFlightGeometry(
        source,
        board,
        handCard?.getBoundingClientRect() ??
          (own ? handSlotRect(player, targetSlotIndex) : undefined),
        own,
      );
      const controlX = startX + (endX - startX) * 0.52 + (own ? -18 : 18);

      const drawFlight: DrawFlight = {
        id: `${game.rev}-${batchIndex}-${player}-${uid}-${index}-draw`,
        kind: "draw",
        uid,
        cardId: drawAnimationCardId(game.uidToCard, uid),
        artworkKey: drawAnimationArtworkKey(game.uidToArtwork, uid),
        player,
        own,
        redraw,
        batchIndex,
        startX,
        startY,
        controlX,
        controlY,
        endX,
        endY,
        width,
        height,
        duration: DRAW_FLIGHT_DURATION,
        delay,
        removeDelay:
          DRAW_FLIGHT_DURATION + delay + DRAW_FLIGHT_REMOVE_BUFFER_MS,
      };
      if (!redraw || finalRedrawBatch) return [drawFlight];

      const returnDelay =
        batchStart +
        MULLIGAN_RETURN_START_MS +
        cardIndex * MULLIGAN_RETURN_STAGGER_MS;
      const returnControlX = endX + (startX - endX) * 0.48 + (own ? 18 : -18);
      return [
        drawFlight,
        {
          ...drawFlight,
          id: `${game.rev}-${batchIndex}-${player}-${uid}-${index}-return`,
          kind: "return",
          startX: endX,
          startY: endY,
          controlX: returnControlX,
          endX: startX,
          endY: startY,
          duration: MULLIGAN_RETURN_DURATION_MS,
          delay: returnDelay,
          removeDelay:
            returnDelay +
            MULLIGAN_RETURN_DURATION_MS +
            DRAW_FLIGHT_REMOVE_BUFFER_MS,
        },
      ];
    },
  );
  return {
    flights: [...handReturnFlights, ...batchFlights],
    handBounds,
    mulliganBatches,
    visibleBatches,
    sortedBatchHands,
    handReturnLead,
  };
}
