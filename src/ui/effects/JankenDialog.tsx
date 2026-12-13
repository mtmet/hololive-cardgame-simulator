import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { DICE_ROLL_MS } from "../../game/engine/animation";
import {
  JANKEN_HANDS,
  JANKEN_LABELS,
  jankenOutcome,
  readJankenReveal,
} from "../../game/engine/janken";
import type { GameState, JankenHand, PlayerId } from "../../game/types";
import { useModalFocus } from "../common/useModalFocus";
import type { ResolutionEffect } from "./ResolutionEffects";

type JankenEffect = Extract<ResolutionEffect, { kind: "janken" }>;
type Round = {
  phase: "choose" | "waiting" | "queued" | "rolling" | "result";
  label: string;
  player: PlayerId;
  first?: JankenHand;
  second?: JankenHand;
};

function currentRound(
  game: GameState,
  viewer: PlayerId | null,
  effects: ResolutionEffect[],
): Round | null {
  if (viewer !== null && game.phase === "finished") return null;
  const effect = effects.find(
    (item): item is JankenEffect => item.kind === "janken",
  );
  if (effect)
    return viewer === null && effect.phase === "queued" ? null : effect;
  if (viewer === null) return null;
  const prompt = game.prompts[0];
  if (prompt?.type === "jankenHand")
    return {
      phase: prompt.player === viewer ? "choose" : "waiting",
      player: prompt.initiator,
      label: prompt.ctx.label,
      first: viewer === prompt.initiator ? prompt.initiatorHand : undefined,
    };
  // 再接続時や相手の演出完了通知を待つ間も、同じ公開結果を保つ。
  if (prompt?.type === "animationDelay" && prompt.kind === "janken") {
    const entry = game.log.find((e) => e.id === prompt.animationLogId);
    const reveal = entry && readJankenReveal(entry.text);
    if (reveal) return { ...reveal, phase: "result", player: prompt.player };
  }
  return null;
}

const symbols: Record<JankenHand, string> = {
  rock: "✊",
  scissors: "✌️",
  paper: "✋",
};

export function JankenDialog({
  game,
  viewer,
  effects,
  onChoose,
}: {
  game: GameState;
  viewer: PlayerId | null;
  effects: ResolutionEffect[];
  onChoose: (hand: JankenHand) => void;
}) {
  const round = currentRound(game, viewer, effects);
  const dialog = useRef<HTMLDialogElement>(null);
  const firstButton = useRef<HTMLButtonElement>(null);
  useModalFocus(dialog, { active: !!round && viewer !== null });
  const choosing = round?.phase === "choose";
  useLayoutEffect(() => {
    if (choosing) firstButton.current?.focus({ preventScroll: true });
  }, [choosing]);
  if (!round) return null;
  const { phase, player, first, second } = round;
  const left = viewer ?? player;
  const right = left === 0 ? 1 : 0;
  const name = (seat: PlayerId) =>
    viewer === null
      ? game.players[seat].name
      : seat === viewer
        ? "あなた"
        : "相手";
  let title = "じゃんけん…";
  if (choosing) title = "出す手を選んでください";
  else if (phase === "waiting") title = "相手の手を待っています";
  else if (phase === "result" && first && second) {
    const outcome = jankenOutcome(first, second);
    const winner = outcome === "win" ? player : player === 0 ? 1 : 0;
    title = outcome === "tie" ? "あいこ" : `${name(winner)}の勝ち`;
  }
  const content = (
    <>
      <header>
        <span className="dice-fx-owner">じゃんけん</span>
        <strong aria-live="polite">{title}</strong>
        <span className="dice-fx-source">{round.label}</span>
      </header>
      <div className="janken-hands">
        {choosing
          ? JANKEN_HANDS.map((hand, index) => (
              <button
                key={hand}
                ref={index === 0 ? firstButton : undefined}
                type="button"
                onClick={() => onChoose(hand)}
              >
                <span className="janken-symbol" aria-hidden="true">
                  {symbols[hand]}
                </span>
                {JANKEN_LABELS[hand]}
              </button>
            ))
          : ([left, right] as const).map((seat) => {
              const hand = seat === player ? first : second;
              const visible =
                phase === "result" || (phase === "waiting" && seat === viewer);
              return (
                <div className="janken-hand" key={seat}>
                  <span>{name(seat)}</span>
                  <span className="janken-symbol" aria-hidden="true">
                    {visible && hand
                      ? symbols[hand]
                      : phase === "rolling"
                        ? symbols.rock
                        : "？"}
                  </span>
                  <strong>{visible && hand ? JANKEN_LABELS[hand] : "…"}</strong>
                </div>
              );
            })}
      </div>
    </>
  );
  const panel = {
    className: "dice-fx-panel janken-panel",
    "data-phase": phase,
    style: { "--dice-roll-time": `${DICE_ROLL_MS}ms` } as CSSProperties,
  };
  if (viewer !== null)
    return (
      <dialog ref={dialog} {...panel} aria-label="じゃんけん">
        {content}
      </dialog>
    );
  // 観戦・ログ再生の演出は操作を奪わず、再生位置に追従する。
  return (
    <div className="resolution-fx-layer janken-playback">
      <div className="dice-fx-backdrop" />
      <section {...panel} role="status" aria-atomic="true">
        {content}
      </section>
    </div>
  );
}
