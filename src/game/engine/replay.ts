import type { GameAction } from "../actions";
import type { GameState, LogEntry, PlayerState, Prompt } from "../types";

interface Changes {
  set: Record<string, unknown>;
  remove: string[];
}
interface Frame {
  /** 入力待ちの局面で選ばれた操作。自動処理や通常の手番は盤面差分のみ。 */
  decision?: GameAction;
  state: Changes;
  players: [Changes, Changes];
  log: LogEntry[];
}
export interface MatchReplay {
  initial: GameState;
  frames: Frame[];
}

/** 実際に確定した盤面の差分を保存する。再生時にルールや乱数を再実行しない。 */
export function startReplay(game: GameState) {
  const { replay: _previous, ...initial } = game;
  game.replay = { initial: structuredClone(initial), frames: [] };
}

const protectedKeys = new Set(["__proto__", "prototype", "constructor"]);
const rootExcluded = new Set([
  "players",
  "log",
  "replay",
  "matchId",
  "startedAt",
]);
function changes(
  before: object,
  after: object,
  exclude?: Set<string>,
): Changes {
  const a = before as Record<string, unknown>,
    b = after as Record<string, unknown>;
  const set: Record<string, unknown> = {},
    remove: string[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (exclude?.has(key) || a[key] === b[key]) continue;
    if (b[key] === undefined) remove.push(key);
    else if (JSON.stringify(a[key]) !== JSON.stringify(b[key]))
      set[key] = b[key];
  }
  return { set, remove };
}

export function extendReplay(
  replay: MatchReplay,
  before: GameState,
  next: GameState,
  action: GameAction,
): MatchReplay {
  const frame: Frame = {
    state: changes(before, next, rootExcluded),
    players: [
      changes(before.players[0], next.players[0]),
      changes(before.players[1], next.players[1]),
    ],
    log: next.log.slice(before.log.length),
  };
  const prompt = before.prompts[0];
  if (prompt && !("duration" in prompt) && action.type !== "concede")
    frame.decision = structuredClone(action);
  return { initial: replay.initial, frames: [...replay.frames, frame] };
}

const obj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
function invalid(): never {
  throw new Error("再生用の盤面データを読み込めません。");
}
function applyChanges<T extends object>(
  before: T,
  patch: Changes,
  excluded?: Set<string>,
): T {
  if (!obj(patch) || !obj(patch.set) || !Array.isArray(patch.remove))
    return invalid();
  for (const key of [...Object.keys(patch.set), ...patch.remove])
    if (typeof key !== "string" || protectedKeys.has(key) || excluded?.has(key))
      return invalid();
  const next = { ...before, ...patch.set };
  for (const key of patch.remove) delete (next as Record<string, unknown>)[key];
  return next;
}

/** 各局面ではその手の新着ログのみを持たせ、長い対戦でも全ログの複製を避ける。 */
export function* iterateReplayPositions(
  replay: MatchReplay,
): Generator<GameState> {
  if (
    !obj(replay) ||
    !obj(replay.initial) ||
    "replay" in replay.initial ||
    !Array.isArray(replay.frames)
  )
    return invalid();
  let previous = replay.initial;
  yield previous;
  for (const frame of replay.frames) {
    if (
      !obj(frame) ||
      !Array.isArray(frame.players) ||
      frame.players.length !== 2 ||
      !Array.isArray(frame.log)
    )
      return invalid();
    const next = applyChanges(previous, frame.state, rootExcluded);
    next.players = [
      applyChanges<PlayerState>(previous.players[0], frame.players[0]),
      applyChanges<PlayerState>(previous.players[1], frame.players[1]),
    ];
    next.log = frame.log;
    yield next;
    previous = next;
  }
}

export function replayPositions(replay: MatchReplay): GameState[] {
  return Array.from(iterateReplayPositions(replay));
}

/** 待機列の途中にある並べ替えも、その選択が実際に解決された手で読む。 */
export function replayChoiceAt(
  replay: MatchReplay,
  positions: GameState[],
  index: number,
  promptIndex: number,
): GameAction | undefined {
  const prompt = positions[index].prompts[promptIndex];
  if (prompt?.type !== "effectPickCard" || !prompt.orderOnly)
    return promptIndex === 0 ? replay.frames[index]?.decision : undefined;

  const matches = (p: Prompt) =>
    p.type === "effectPickCard" &&
    p.player === prompt.player &&
    p.from === prompt.from &&
    p.orderOnly === prompt.orderOnly &&
    p.uids.length === prompt.uids.length &&
    p.uids.every((uid, i) => uid === prompt.uids[i]);
  let ahead = positions[index].prompts
    .slice(0, promptIndex)
    .filter(matches).length;
  for (let i = index; i < replay.frames.length; i++) {
    const queue = positions[i].prompts;
    if (queue.filter(matches).length <= ahead) return;
    if (!matches(queue[0])) continue;
    if (ahead > 0) {
      ahead--;
      continue;
    }
    const frame = replay.frames[i];
    if (frame.decision) return frame.decision;
    // 戻す操作だけが記録された手では、確定後の山の並びからも順番が分かる。
    const next = positions[i + 1];
    if (
      next.phase === "finished" ||
      frame.log.length !== 1 ||
      frame.log[0].player !== prompt.player
    )
      return;
    const player = next.players[prompt.player];
    const pile =
      prompt.from === "cheer"
        ? player.cheerDeck
        : prompt.from === "holo"
          ? player.holoPower
          : player.deck;
    const n = prompt.uids.length;
    const ordered =
      prompt.orderOnly === "bottom" ? pile.slice(-n) : pile.slice(0, n);
    if (
      n > 0 &&
      ordered.length === n &&
      prompt.uids.every((uid) => ordered.includes(uid))
    )
      return { type: "resolveEffectPickCard", uids: ordered };
    return;
  }
}
