import { count, object, seat, validLogEntry, validPrompt } from "./validation";
import { isGameAction } from "../actions";
import type {
  GameState,
  LogEntry,
  PlayerId,
  PublicBoardCounts,
} from "../types";
import { iterateReplayPositions, type MatchReplay } from "../engine/replay";
import { cardIndex, getCard } from "../../data/loader";
import { publicBoardCounts } from "../engine/logging";

export type ReviewViewer = PlayerId | "spectator";
export interface MatchReview {
  format: "hololive-match-log";
  version: 1;
  matchId: string;
  startedAt: number;
  players: [string, string];
  viewer: ReviewViewer;
  winner: PlayerId | null;
  reason: string | null;
  finalBoard: PublicBoardCounts;
  replay: MatchReplay;
  entries: Pick<LogEntry, "id" | "turn" | "player" | "text" | "board">[];
}

export function finishMatchReview(
  game: GameState,
  viewer: ReviewViewer,
): MatchReview {
  if (game.phase !== "finished" || !game.replay)
    throw new Error("終了した対戦の再生記録がありません。");
  const replay = game.replay;
  return {
    format: "hololive-match-log",
    version: 1,
    matchId: game.matchId,
    startedAt: game.startedAt,
    players: [game.players[0].name, game.players[1].name],
    viewer,
    winner: game.winner,
    reason: game.winReason,
    finalBoard: publicBoardCounts(game),
    replay,
    entries: [replay.initial.log, ...replay.frames.map((f) => f.log)]
      .flat()
      .map((e) => ({
        id: e.id,
        turn: e.turn,
        player: e.player,
        text: e.text,
        ...(e.board && { board: e.board }),
      })),
  };
}

function invalid(): never {
  throw new Error("対戦ログの内容を読み込めません。");
}

function isReplay(v: unknown): v is MatchReplay {
  return object(v) && object(v.initial) && Array.isArray(v.frames);
}

function validateReplayBoard(s: GameState) {
  if (
    !object(s) ||
    !count(s.rev) ||
    !count(s.turn) ||
    !seat(s.turnPlayer) ||
    !seat(s.firstPlayer) ||
    !["setup", "playing", "finished"].includes(s.phase) ||
    !["reset", "draw", "cheer", "main", "performance", "end"].includes(
      s.step,
    ) ||
    !object(s.uidToCard) ||
    !object(s.uidToArtwork) ||
    !Array.isArray(s.players) ||
    s.players.length !== 2 ||
    !Array.isArray(s.prompts) ||
    !Array.isArray(s.turnModifiers) ||
    !Array.isArray(s.skipResetActivate) ||
    !s.skipResetActivate.every((id) => Number.isSafeInteger(id))
  )
    return invalid();
  if (!s.prompts.every((pr) => validPrompt(pr, s.uidToCard))) return invalid();
  for (const mod of s.turnModifiers) {
    if (
      !object(mod) ||
      !Number.isSafeInteger(mod.stackId) ||
      typeof mod.artPlus !== "number" ||
      !Number.isFinite(mod.artPlus)
    )
      return invalid();
  }
  for (const [, cardId] of Object.entries(s.uidToCard)) {
    if (typeof cardId !== "string" || !cardIndex.has(cardId)) return invalid();
  }
  for (const [uid, artwork] of Object.entries(s.uidToArtwork)) {
    if (
      typeof artwork !== "string" ||
      !Object.hasOwn(s.uidToCard, uid) ||
      !getCard(s.uidToCard[uid]).imageVariants.includes(artwork)
    )
      return invalid();
  }
  const known = (uid: unknown) =>
    typeof uid === "string" &&
    Object.hasOwn(s.uidToCard, uid) &&
    cardIndex.has(s.uidToCard[uid]);
  const knownType = (
    uid: unknown,
    type: "oshi" | "holomen" | "yell" | "support",
  ) => known(uid) && getCard(s.uidToCard[uid as string]).cardType === type;
  const zone = (list: unknown) => Array.isArray(list) && list.every(known);
  const typedZone = (list: unknown, type: "holomen" | "yell" | "support") =>
    Array.isArray(list) && list.every((uid) => knownType(uid, type));
  for (const p of s.players) {
    if (
      !object(p) ||
      typeof p.name !== "string" ||
      !knownType(p.oshiUid, "oshi") ||
      !Array.isArray(p.back) ||
      ![p.hand, p.deck, p.life, p.archive, p.cheerDeck, p.holoPower].every(
        zone,
      ) ||
      (p.resolvingSupports !== undefined && !zone(p.resolvingSupports))
    )
      return invalid();
    if (p.back.some((stack) => stack === null)) return invalid();
    for (const stack of [p.center, p.collab, ...p.back]) {
      if (
        stack !== null &&
        (!object(stack) ||
          !count(stack.id) ||
          !Number.isFinite(stack.damage) ||
          !typedZone(stack.cards, "holomen") ||
          !stack.cards.length ||
          !typedZone(stack.supports, "support") ||
          !typedZone(stack.yells, "yell"))
      )
        return invalid();
    }
  }
}
function board(value: unknown): PublicBoardCounts {
  if (!Array.isArray(value) || value.length !== 2) return invalid();
  const side = (v: unknown) => {
    if (
      !object(v) ||
      !count(v.life) ||
      !count(v.hand) ||
      !count(v.deck) ||
      !count(v.stage)
    )
      return invalid();
    return { life: v.life, hand: v.hand, deck: v.deck, stage: v.stage };
  };
  return [side(value[0]), side(value[1])];
}

function sameBoard(a: PublicBoardCounts, b: PublicBoardCounts): boolean {
  return a.every(
    (side, i) =>
      side.life === b[i].life &&
      side.hand === b[i].hand &&
      side.deck === b[i].deck &&
      side.stage === b[i].stage,
  );
}

/** CPUの中断データでも、再開後に引き継ぐ各手を終局ログと同じ基準で検証する。 */
export function validateReplay(
  replay: unknown,
  matchId: string,
  entries: MatchReview["entries"],
) {
  if (
    !isReplay(replay) ||
    !replay.frames.every(
      (f) =>
        object(f) && (f.decision === undefined || isGameAction(f.decision)),
    )
  )
    return invalid();
  let logCount = 0;
  let final = replay.initial;
  for (const s of iterateReplayPositions(replay)) {
    validateReplayBoard(s);
    final = s;
    if (s.matchId !== matchId || !Array.isArray(s.log)) return invalid();
    for (const e of s.log) {
      const line = entries[logCount++];
      if (
        !validLogEntry(e, s) ||
        !line ||
        e.id !== line.id ||
        e.turn !== line.turn ||
        e.player !== line.player ||
        e.text !== line.text ||
        (e.board === undefined) !== (line.board === undefined) ||
        (e.board !== undefined && !sameBoard(board(e.board), board(line.board)))
      )
        return invalid();
    }
  }
  if (logCount !== entries.length) return invalid();
  return { replay, final };
}

export function parseMatchReview(text: string): MatchReview {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("JSONファイルを読み込めません。");
  }
  if (
    !object(data) ||
    data.format !== "hololive-match-log" ||
    data.version !== 1
  )
    throw new Error("対応する対戦ログファイルを選んでください。");
  if (
    typeof data.matchId !== "string" ||
    !/^[a-f0-9]{32}$/.test(data.matchId) ||
    !count(data.startedAt) ||
    !Number.isFinite(new Date(data.startedAt).valueOf()) ||
    !Array.isArray(data.players) ||
    data.players.length !== 2 ||
    !data.players.every((p) => typeof p === "string") ||
    !(seat(data.viewer) || data.viewer === "spectator") ||
    !(data.winner === null || seat(data.winner)) ||
    !(data.reason === null || typeof data.reason === "string") ||
    !Array.isArray(data.entries) ||
    !data.entries.length
  )
    return invalid();
  let previousTurn = 0;
  const entries = data.entries.map((e: unknown, index: number) => {
    if (
      !object(e) ||
      e.id !== index + 1 ||
      !count(e.turn) ||
      e.turn < previousTurn ||
      !(e.player === null || seat(e.player)) ||
      typeof e.text !== "string"
    )
      return invalid();
    previousTurn = e.turn;
    return {
      id: index + 1,
      turn: e.turn,
      player: e.player,
      text: e.text,
      ...(e.board !== undefined && { board: board(e.board) }),
    };
  });
  const { replay, final } = validateReplay(data.replay, data.matchId, entries);
  const finalBoard = board(data.finalBoard);
  if (
    final.startedAt !== data.startedAt ||
    final.phase !== "finished" ||
    final.winner !== data.winner ||
    final.winReason !== data.reason ||
    !sameBoard(finalBoard, publicBoardCounts(final)) ||
    final.players.some((p, i) => p.name !== (data.players as string[])[i])
  )
    return invalid();
  return {
    replay,
    format: data.format,
    version: data.version,
    matchId: data.matchId,
    startedAt: data.startedAt,
    players: [data.players[0], data.players[1]],
    viewer: data.viewer,
    winner: data.winner,
    reason: data.reason,
    finalBoard,
    entries,
  };
}
