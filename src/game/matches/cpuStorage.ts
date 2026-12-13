import { getCard } from "../../data/loader";
import { validateReplay } from "./review";
import {
  count as integer,
  object as record,
  validLogEntry,
  validPrompt,
} from "./validation";
import { isAiLevel, type AiLevel } from "../ai/types";
import type { TurnOrderChoice } from "../ai/setup";
import { parseDecksJson } from "../decks/storage";
import { CPU_RULES_VERSION } from "./rulesVersion";
import type { DeckList, GameState } from "../types";
import { gameViewFor } from "../view";

export const CPU_MATCH_STORAGE_KEY = "hololive-cardgame.cpu-match";
export interface CpuMatchConfig {
  playerDeck: DeckList;
  cpuDeck: DeckList;
  level: AiLevel;
  turnOrder: TurnOrderChoice;
  playerDeckRandom: boolean;
  cpuDeckRandom: boolean;
}
export interface SavedCpuMatch {
  sessionId: string;
  updatedAt: number;
  config: CpuMatchConfig;
  aiSeed: number;
  game: GameState;
  cardSignatures: Record<string, string>;
}
export interface CpuMatchLoadResult {
  save: SavedCpuMatch | null;
  raw: string | null;
  error: string | null;
}
type MatchStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const source = (storage?: MatchStorage) => storage ?? window.localStorage;
// 誤った編集・欠損の検出用。暗号化や改ざん防止ではない。
export function cpuSaveChecksum(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}
function cardSignature(id: string): string {
  const { imageVariants: _images, ...rules } = getCard(id);
  return cpuSaveChecksum(JSON.stringify(rules));
}
export function cpuMatchCardSignatures(
  game: GameState,
): Record<string, string> {
  return Object.fromEntries(
    [...new Set(Object.values(game.uidToCard))]
      .sort()
      .map((id) => [id, cardSignature(id)]),
  );
}

// 効果の継続情報も含め全状態を保存する。視点用のマスク済み状態は保存しない。
function validateSave(value: unknown): asserts value is SavedCpuMatch {
  if (
    !record(value) ||
    typeof value.sessionId !== "string" ||
    !value.sessionId ||
    !integer(value.updatedAt) ||
    !integer(value.aiSeed) ||
    value.aiSeed > 0xffffffff ||
    !record(value.config) ||
    !record(value.game) ||
    !record(value.cardSignatures)
  )
    throw new Error("保存データが破損しています。");
  const { config, game } = value;
  if (
    !isAiLevel(config.level) ||
    typeof config.playerDeckRandom !== "boolean" ||
    typeof config.cpuDeckRandom !== "boolean" ||
    !["random", "first", "second"].includes(String(config.turnOrder)) ||
    parseDecksJson(JSON.stringify([config.playerDeck, config.cpuDeck])).decks
      .length !== 2
  )
    throw new Error(
      "保存されたデッキや対戦設定を読み込めません。カードデータが変更された可能性があります。",
    );
  if (
    typeof game.matchId !== "string" ||
    !/^[a-f0-9]{32}$/.test(game.matchId) ||
    !integer(game.startedAt) ||
    !Number.isFinite(new Date(game.startedAt).valueOf()) ||
    !integer(game.rev) ||
    !integer(game.turn) ||
    !integer(game.nextStackId) ||
    !["setup", "playing", "finished"].includes(String(game.phase)) ||
    !["reset", "draw", "cheer", "main", "performance", "end"].includes(
      String(game.step),
    ) ||
    ![0, 1].includes(game.turnPlayer as number) ||
    ![0, 1].includes(game.firstPlayer as number) ||
    !Array.isArray(game.players) ||
    game.players.length !== 2 ||
    !record(game.uidToCard) ||
    !Array.isArray(game.prompts) ||
    !Array.isArray(game.log) ||
    !Array.isArray(game.turnModifiers) ||
    !record(game.usedTriggersThisTurn) ||
    !Array.isArray(game.extraTurns) ||
    !Array.isArray(game.diceMods) ||
    !Array.isArray(game.skipResetActivate) ||
    !game.skipResetActivate.every((id) => Number.isSafeInteger(id))
  )
    throw new Error("保存された盤面を読み込めません。");
  for (const key of [
    "turnsStarted",
    "downsThisTurn",
    "downsPrevTurn",
    "usedSupportNamesThisTurn",
    "usedSupportTypesThisTurn",
    "usedSupportTagTypesThisTurn",
    "deckArchivedThisTurn",
    "diceRollsThisTurn",
    "stageToDeckThisTurn",
    "stageYellArchivedThisTurn",
    "downedUidsThisTurn",
    "downedUidsPrevTurn",
    "noRestResetStackIds",
    "artUsesThisTurn",
    "bloomedCardUidsThisTurn",
  ])
    if (!Array.isArray(game[key]) || game[key].length !== 2)
      throw new Error("保存された盤面を読み込めません。");
  for (const mod of game.turnModifiers)
    if (
      !record(mod) ||
      !Number.isSafeInteger(mod.stackId) ||
      typeof mod.artPlus !== "number" ||
      !Number.isFinite(mod.artPlus)
    )
      throw new Error("保存された盤面を読み込めません。");
  for (const prompt of game.prompts)
    if (!validPrompt(prompt, game.uidToCard))
      throw new Error("保存された効果処理を読み込めません。");
  for (const id of Object.values(game.uidToCard)) {
    if (
      typeof id !== "string" ||
      value.cardSignatures[id] !== cardSignature(id)
    )
      throw new Error(
        "使用カードの内容が更新されています。この対戦は再開できません。",
      );
  }
  const uids = (list: unknown) => {
    if (
      !Array.isArray(list) ||
      list.some(
        (uid) =>
          typeof uid !== "string" ||
          !Object.hasOwn(game.uidToCard as object, uid),
      )
    )
      throw new Error("保存されたカードを読み込めません。");
  };
  for (const player of game.players) {
    if (
      !record(player) ||
      typeof player.name !== "string" ||
      typeof player.oshiUid !== "string" ||
      !Object.hasOwn(game.uidToCard, player.oshiUid) ||
      getCard(game.uidToCard[player.oshiUid] as string).cardType !== "oshi" ||
      !Array.isArray(player.back) ||
      (player.mulliganCount !== undefined && !integer(player.mulliganCount))
    )
      throw new Error("保存されたプレイヤーを読み込めません。");
    for (const key of [
      "deck",
      "cheerDeck",
      "hand",
      "archive",
      "holoPower",
      "life",
    ])
      uids(player[key]);
    if (player.resolvingSupports !== undefined) uids(player.resolvingSupports);
    for (const key of [
      "usedOshiSkillThisTurn",
      "usedSpOshiSkill",
      "usedLimitedThisTurn",
      "usedBatonTouchThisTurn",
      "usedCollabThisTurn",
      "usedCenterArtThisTurn",
      "usedCollabArtThisTurn",
      "voluntaryMulliganDone",
    ])
      if (typeof player[key] !== "boolean")
        throw new Error("保存された使用状況を読み込めません。");
    if (
      Array.isArray(player.back) &&
      player.back.some((stack: unknown) => stack === null)
    )
      throw new Error("保存されたホロメンを読み込めません。");
    for (const stack of [player.center, player.collab, ...player.back]) {
      if (stack === null) continue;
      if (
        !record(stack) ||
        !integer(stack.id) ||
        // HP指定は最大HPを超えられるため、負っているダメージは負数にもなる。
        !Number.isSafeInteger(stack.damage) ||
        !integer(stack.enteredTurn) ||
        ["resting", "faceDown", "bloomedThisTurn", "usedArtsThisTurn"].some(
          (key) => typeof stack[key] !== "boolean",
        )
      )
        throw new Error("保存されたホロメンを読み込めません。");
      for (const key of ["cards", "yells", "supports"]) uids(stack[key]);
      const cardMap = game.uidToCard as Record<string, string>;
      if (
        !(stack.cards as string[]).length ||
        !(stack.cards as string[]).every(
          (uid) => getCard(cardMap[uid]).cardType === "holomen",
        ) ||
        !(stack.yells as string[]).every(
          (uid) => getCard(cardMap[uid]).cardType === "yell",
        ) ||
        !(stack.supports as string[]).every(
          (uid) => getCard(cardMap[uid]).cardType === "support",
        )
      )
        throw new Error("保存されたホロメンを読み込めません。");
    }
  }
  if (!record(game.uidToArtwork))
    throw new Error("保存されたイラストを読み込めません。");
  for (const [uid, artwork] of Object.entries(game.uidToArtwork))
    if (
      typeof artwork !== "string" ||
      !Object.hasOwn(game.uidToCard, uid) ||
      typeof game.uidToCard[uid] !== "string" ||
      !getCard(game.uidToCard[uid] as string).imageVariants.includes(artwork)
    )
      throw new Error(
        "使用イラストが見つかりません。この対戦は再開できません。",
      );
  const state = game as unknown as GameState;
  let turn = 0;
  for (const [index, entry] of state.log.entries()) {
    if (
      !validLogEntry(entry, state) ||
      entry.id !== index + 1 ||
      entry.turn < turn
    )
      throw new Error("保存された対戦ログを読み込めません。");
    turn = entry.turn;
  }
  if (state.replay !== undefined) {
    try {
      const { final } = validateReplay(state.replay, state.matchId, state.log);
      if (
        final.startedAt !== state.startedAt ||
        final.rev !== state.rev ||
        final.turn !== state.turn ||
        final.turnPlayer !== state.turnPlayer ||
        final.step !== state.step ||
        final.phase !== state.phase
      )
        throw new Error("再生記録と現在の盤面が一致しません。");
    } catch {
      throw new Error("保存された対戦ログを読み込めません。");
    }
  }
  gameViewFor(state, 0);
  gameViewFor(state, 1);
}

export function loadCpuMatch(storage?: MatchStorage): CpuMatchLoadResult {
  let raw: string | null = null;
  try {
    raw = source(storage).getItem(CPU_MATCH_STORAGE_KEY);
    if (raw === null) return { save: null, raw, error: null };
    const envelope: unknown = JSON.parse(raw);
    if (
      !record(envelope) ||
      envelope.version !== 2 ||
      typeof envelope.payload !== "string" ||
      envelope.checksum !== cpuSaveChecksum(envelope.payload)
    )
      throw new Error("保存データが破損しているか、未対応の形式です。");
    if (envelope.rulesVersion !== CPU_RULES_VERSION)
      throw new Error(
        "対戦ルールが更新されています。この対戦は再開できません。",
      );
    const save: unknown = JSON.parse(envelope.payload);
    validateSave(save);
    return {
      save: save.game.phase === "finished" ? null : save,
      raw,
      error: null,
    };
  } catch (error) {
    return {
      save: null,
      raw,
      error:
        error instanceof Error ? error.message : "保存データを読み込めません。",
    };
  }
}

export class CpuSaveConflictError extends Error {
  constructor() {
    super(
      "別のタブで保存データが変更されました。設定画面から再開してください。",
    );
  }
}
// 以前に読み込んだ内容と一致する場合だけ上書きする。古いタブからの進行で壊さない。
export function writeCpuMatch(
  save: SavedCpuMatch,
  expectedRaw: string | null,
  storage?: MatchStorage,
): string {
  const destination = source(storage);
  if (destination.getItem(CPU_MATCH_STORAGE_KEY) !== expectedRaw)
    throw new CpuSaveConflictError();
  const payload = JSON.stringify(save);
  const raw = JSON.stringify({
    version: 2,
    rulesVersion: CPU_RULES_VERSION,
    checksum: cpuSaveChecksum(payload),
    payload,
  });
  destination.setItem(CPU_MATCH_STORAGE_KEY, raw);
  return raw;
}
export function clearCpuMatch(
  expectedRaw: string | null,
  storage?: MatchStorage,
): void {
  const destination = source(storage);
  if (destination.getItem(CPU_MATCH_STORAGE_KEY) !== expectedRaw)
    throw new CpuSaveConflictError();
  destination.removeItem(CPU_MATCH_STORAGE_KEY);
}
