import { cardIndex, getCard } from "../../data/loader";
import type { GameState, LogEntry, PlayerId, Prompt } from "../types";

export const object = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x);
export const seat = (x: unknown): x is PlayerId => x === 0 || x === 1;
export const count = (x: unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

function validCardImage(id: unknown, key: unknown): boolean {
  return (
    typeof id === "string" &&
    cardIndex.has(id) &&
    (key === undefined ||
      (typeof key === "string" && getCard(id).imageVariants.includes(key)))
  );
}

const labeledChoice = (c: unknown) =>
  object(c) && typeof c.id === "string" && typeof c.label === "string";

/** 選択画面と再生画面で直接参照する値を、表示前に確認する。 */
export function validPrompt(
  p: unknown,
  cards: Record<string, unknown>,
): p is Prompt {
  if (!object(p) || !seat(p.player)) return false;
  const known = (uid: unknown) =>
    typeof uid === "string" && Object.hasOwn(cards, uid);
  const hasContext =
    object(p.ctx) &&
    seat(p.ctx.player) &&
    typeof p.ctx.label === "string" &&
    Array.isArray(p.ctx.rest);
  if (p.ctx !== undefined && !hasContext) return false;
  switch (p.type) {
    case "effectPickCard":
      return (
        hasContext &&
        Array.isArray(p.uids) &&
        p.uids.every(known) &&
        count(p.pickMin) &&
        count(p.pickMax) &&
        typeof p.from === "string" &&
        typeof p.dest === "string" &&
        typeof p.restTo === "string" &&
        (p.deckPreview === undefined ||
          (Array.isArray(p.deckPreview) &&
            p.deckPreview.every(
              (c) => object(c) && validCardImage(c.cardId, c.artworkKey),
            )))
      );
    case "effectArchiveHand":
      return (
        hasContext &&
        count(p.count) &&
        (p.eligible === undefined ||
          (Array.isArray(p.eligible) && p.eligible.every(known)))
      );
    case "effectTarget":
      return (
        hasContext &&
        object(p.apply) &&
        Array.isArray(p.chosen) &&
        p.chosen.every((c) => object(c) && seat(c.player) && count(c.stackId))
      );
    case "effectAttach":
      return known(p.uid);
    case "cheerAssign":
      return known(p.yellUid);
    case "effectConfirm":
      return (
        hasContext && typeof p.label === "string" && Array.isArray(p.thenOps)
      );
    case "ruleAbilityChoice":
    case "damageReplacementChoice":
      return (
        Array.isArray(p.choices) &&
        p.choices.every(labeledChoice) &&
        (p.type === "ruleAbilityChoice" || hasContext)
      );
    case "ruleDownChoice":
      return (
        Array.isArray(p.choices) &&
        p.choices.every(
          (c) => object(c) && count(c.stackId) && typeof c.label === "string",
        )
      );
    case "triggerAbilityChoice":
      return (
        hasContext &&
        Array.isArray(p.abilities) &&
        p.abilities.every(labeledChoice)
      );
    case "mulliganPenalty":
      return count(p.count);
    case "jankenHand":
      return hasContext && seat(p.initiator) && Array.isArray(p.winOps);
    case "reactiveSkill":
      return (
        hasContext &&
        typeof p.skillName === "string" &&
        typeof p.description === "string"
      );
    case "declareDice":
      return hasContext;
    case "animationDelay":
      return (
        hasContext && Number.isFinite(p.duration) && count(p.animationLogId)
      );
    case "setupReveal":
    case "liveStart":
      return Number.isFinite(p.duration);
    case "chooseCenter":
    case "mulliganChoice":
    case "placeBack":
    case "placeCenter":
      return true;
    default:
      return false;
  }
}

// 倍にする効果は重複し得る。1～6に限定できるのは修正前の出目だけ。
const dice = (v: unknown, raw = false): v is number[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((n) => count(n) && n >= 1 && (!raw || n <= 6));

/** 保存時とインポート時で、演出が参照するカードと画像の検証を揃える。 */
export function validLogEntry(
  e: unknown,
  s: Pick<GameState, "uidToCard" | "uidToArtwork" | "players">,
): e is LogEntry {
  if (
    !object(e) ||
    !count(e.id) ||
    !count(e.turn) ||
    typeof e.text !== "string" ||
    !(e.player === null || seat(e.player)) ||
    (e.publicText !== undefined && typeof e.publicText !== "string")
  )
    return false;
  const draw = e.draw;
  if (
    draw !== undefined &&
    (!object(draw) ||
      (draw.kind !== "draw" && draw.kind !== "mulligan") ||
      !Array.isArray(draw.uids) ||
      !draw.uids.every(
        (uid) =>
          typeof uid === "string" &&
          (Object.hasOwn(s.uidToCard, uid) ||
            /^hidden:p[01]:hand:\d+$/.test(uid) ||
            /^hidden-(?:mulligan|draw)-\d+-\d+$/.test(uid)),
      ))
  )
    return false;
  const a = e.animation;
  if (a === undefined) return true;
  if (
    !object(a) ||
    typeof a.label !== "string" ||
    (a.sourceStackId !== undefined && !count(a.sourceStackId)) ||
    (a.sourceOshi !== undefined && typeof a.sourceOshi !== "boolean") ||
    (a.sourcePublic !== undefined && typeof a.sourcePublic !== "boolean") ||
    (a.sourceUid !== undefined && typeof a.sourceUid !== "string")
  )
    return false;
  const uid =
    a.sourceUid ??
    (a.sourceOshi && seat(e.player) ? s.players[e.player].oshiUid : undefined);
  if (
    uid !== undefined &&
    !Object.hasOwn(s.uidToCard, uid) &&
    !/^hidden-log-source-\d+$/.test(uid)
  )
    return false;
  if (a.sourceCardId !== undefined) {
    const artwork =
      uid !== undefined && Object.hasOwn(s.uidToArtwork, uid)
        ? s.uidToArtwork[uid]
        : undefined;
    if (!validCardImage(a.sourceCardId, artwork)) return false;
    if (
      a.sourceUid !== undefined &&
      Object.hasOwn(s.uidToCard, a.sourceUid) &&
      s.uidToCard[a.sourceUid] !== a.sourceCardId
    )
      return false;
  }
  return (
    a.kind === "effect" ||
    (a.kind === "dice" &&
      dice(a.results) &&
      dice(a.rolledResults, true) &&
      a.results.length === a.rolledResults.length &&
      (a.versus === undefined || typeof a.versus === "boolean") &&
      (a.rollId === undefined || count(a.rollId)) &&
      (a.summaries === undefined ||
        (Array.isArray(a.summaries) &&
          a.summaries.every(
            (item) =>
              object(item) &&
              typeof item.label === "string" &&
              Number.isFinite(item.value) &&
              (item.unit === undefined ||
                item.unit === "回" ||
                item.unit === "枚"),
          ))))
  );
}
