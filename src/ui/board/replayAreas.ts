import { getCard } from "../../data/loader";
import type { GameAction } from "../../game/actions";
import * as E from "../../game/engine";
import { JANKEN_LABELS } from "../../game/engine/janken";
import type {
  GameState,
  PlayerId,
  Prompt,
  StagePosition,
} from "../../game/types";
import { pickSubject, targetEffectLabel } from "./dialogs/pickGuidance";
import { selectableStackIds } from "./gameSelection";

const labels = {
  oshi: "推し",
  hand: "手札",
  deck: "デッキ",
  cheerDeck: "エールデッキ",
  life: "ライフ",
  holoPower: "ホロパワー",
  archive: "アーカイブ",
  resolvingSupports: "使用中のサポート",
  center: "センター",
  collab: "コラボ",
  choice: "選択内容",
};
export type ReplayZone = keyof typeof labels | StagePosition;
export type ReplayArea = {
  player: PlayerId;
  zone: ReplayZone;
  promptIndex?: number;
  displayedHand?: string[];
};
export function zoneLabel(zone: ReplayZone) {
  return typeof zone === "string" ? labels[zone] : `バック${zone.back + 1}`;
}
export type ReplayCard = {
  cardId: string;
  artworkKey?: string;
  position?: string;
};
type Group = {
  title: string;
  cards: ReplayCard[];
  note?: string;
  numbered?: boolean;
};

export function areaGroups(
  game: GameState,
  area: ReplayArea,
  decision?: GameAction,
): Group[] {
  const { player, zone } = area;
  const p = game.players[player];
  const positions = new Map<string, string>();
  const group = (
    title: string,
    uids: readonly string[],
    note?: string,
  ): Group => ({
    title,
    cards: uids.map((uid) => ({
      cardId: game.uidToCard[uid],
      artworkKey: game.uidToArtwork[uid],
      position: positions.get(uid),
    })),
    note,
  });
  const orderedGroup = (
    title: string,
    uids: readonly string[],
    note?: string,
  ): Group => ({
    ...group(title, uids, note),
    numbered: true,
  });
  if (typeof zone !== "string" || zone === "center" || zone === "collab") {
    const stack = E.getStack(p, zone);
    if (!stack) return [group("ステージ", [])];
    return [
      orderedGroup("ホロメン（上から）", stack.cards),
      group("付いているサポート", stack.supports),
      group("付いているエール", stack.yells),
    ];
  }
  if (zone !== "choice") {
    if (zone === "hand") return [group("手札", area.displayedHand ?? p.hand)];
    if (zone === "oshi") return [group("推しホロメン", [p.oshiUid])];
    if (zone === "resolvingSupports")
      return [group(zoneLabel(zone), p.resolvingSupports ?? [])];
    const topFirst = zone === "archive" ? [...p.archive].reverse() : p[zone];
    return [orderedGroup("上から順に表示", topFirst)];
  }

  const prompt = game.prompts[area.promptIndex ?? 0];
  for (const pl of game.players) {
    for (const { pos, stack } of E.allStacks(pl))
      positions.set(stack.cards[0], `${pl.name}の${zoneLabel(pos)}`);
  }
  const stackUid = (id?: number) =>
    id === undefined ? undefined : E.findStackById(game, id)?.stack.cards[0];
  const ctx = "ctx" in prompt ? prompt.ctx : undefined;
  const source =
    ctx?.sourceSupportUid ?? ctx?.sourceCardUid ?? stackUid(ctx?.sourceStackId);
  const groups: Group[] = [];
  if (ctx?.revealed?.length) groups.push(group("確認したカード", ctx.revealed));
  if (ctx?.pickedCards?.length)
    groups.push(group("この効果で先に選んだカード", ctx.pickedCards));
  const stackChoices = (title: string) =>
    groups.push(
      group(
        title,
        [...selectableStackIds(game, player, { prompt })].flatMap(
          (id) => stackUid(id) ?? [],
        ),
      ),
    );
  if (source) groups.push(group("効果の発生元", [source]));
  const abilityUid = (a?: {
    sourceSupportUid?: string;
    sourceStackId?: number;
    reactive?: unknown;
  }) =>
    a?.sourceSupportUid ??
    stackUid(a?.sourceStackId) ??
    (a?.reactive ? p.oshiUid : undefined);
  const choice = (label: string, uid?: string) =>
    groups.push(group(label, uid ? [uid] : []));
  let options: { id: string; label: string; uid?: string }[] = [];
  let resultTitle: string;
  let optionTitle = "";
  switch (prompt.type) {
    case "mulliganChoice":
      resultTitle = "手札の引き直し";
      groups.push(group("引き直しを決める前の手札", p.hand));
      break;
    case "placeCenter":
    case "placeBack": {
      const zone = prompt.type === "placeCenter" ? "センター" : "バック";
      resultTitle =
        decision?.type === "resolvePlaceBackDone"
          ? "バックへの配置"
          : `${zone}に置いたホロメン`;
      groups.push(
        group(
          `${zone}に置けた手札のホロメン`,
          prompt.type === "placeBack" && E.stageCount(p) >= 6
            ? []
            : p.hand.filter((uid) => {
                const c = getCard(game.uidToCard[uid]);
                return (
                  c.cardType === "holomen" &&
                  (c.bloomLevel === "Debut" ||
                    (prompt.type === "placeBack" && c.bloomLevel === "Spot"))
                );
              }),
        ),
      );
      break;
    }
    case "mulliganPenalty":
      resultTitle = "デッキの下に戻した手札";
      groups.push(
        group(
          "引き直し後にデッキの下に戻せた手札",
          p.hand,
          `戻す枚数は${prompt.count}枚です。`,
        ),
      );
      break;
    case "chooseCenter":
      resultTitle = "センターに移動したホロメン";
      stackChoices("センターに移動できたバックのホロメン");
      break;
    case "cheerAssign":
      resultTitle = "実際にエールを送ったホロメン";
      groups.push(group("送るエール", [prompt.yellUid]));
      stackChoices("エールの送り先に選べたホロメン");
      break;
    case "effectAttach":
      resultTitle = "サポートの付け先に選んだホロメン";
      groups.push(
        group(
          "付けるサポート",
          E.sharedAttachmentPrompts(game, prompt).map((a) => a.uid),
        ),
      );
      stackChoices("サポートの付け先に選べたホロメン");
      break;
    case "effectTarget": {
      const effect = targetEffectLabel(prompt);
      resultTitle = `${effect}の対象に選んだホロメン`;
      if (prompt.chosen.length)
        groups.push(
          group(
            `すでに${effect}の対象に選んだホロメン`,
            prompt.chosen.flatMap((t) => stackUid(t.stackId) ?? []),
          ),
        );
      stackChoices(`${effect}の対象に選べたホロメン`);
      break;
    }
    case "effectArchiveHand":
      resultTitle = "アーカイブした手札";
      groups.push(group("アーカイブに送れた手札", prompt.eligible ?? p.hand));
      break;
    case "effectPickCard": {
      if (prompt.orderOnly) {
        const zone =
          prompt.from === "cheer"
            ? "エールデッキ"
            : prompt.from === "holo"
              ? "ホロパワー"
              : "デッキ";
        const bottom = prompt.orderOnly === "bottom";
        const destination = `${zone}の${bottom ? "下" : "上"}`;
        if (decision?.type === "resolveEffectPickCard") {
          groups.unshift(
            orderedGroup(
              `${destination}に戻した順番`,
              decision.uids,
              `以下の順番で${destination}に戻しました。`,
            ),
          );
          return groups;
        }
        groups.push(
          group(
            `${destination}に戻すカード`,
            prompt.uids,
            "戻した順番の記録はありません。",
          ),
        );
        return groups;
      }
      const subject = pickSubject(prompt);
      resultTitle = `${subject}の選択結果`;
      if (prompt.pickMax === 0 && prompt.uids.length)
        groups.push(group("確認できたカード", prompt.uids));
      if (prompt.pickMax > 0)
        groups.push(
          group(
            `${subject}の選択肢`,
            prompt.uids.filter(
              (uid) =>
                !prompt.pickFilter ||
                E.cardMatchesFilter(game, player, uid, prompt.pickFilter),
            ),
            prompt.orderLabel,
          ),
        );
      if (prompt.deckPreview?.length)
        groups.push({
          title:
            prompt.from === "cheer"
              ? "確認できたエールデッキのカード"
              : "確認できたデッキのカード",
          cards: prompt.deckPreview,
          numbered: prompt.uids.length === 0,
        });
      if (prompt.pickMax === 0) return groups;
      break;
    }
    case "ruleDownChoice":
      resultTitle = "先にダウン処理するために選んだホロメン";
      groups.push(
        group(
          "先にダウン処理できたホロメン",
          prompt.choices.flatMap((c) => stackUid(c.stackId) ?? []),
        ),
      );
      break;
    case "ruleAbilityChoice":
      resultTitle = "先に解決するために選んだダウン時能力";
      optionTitle = "先に解決できたダウン時能力";
      options = prompt.choices.map((c) => ({
        ...c,
        uid: abilityUid(
          game.ruleResolution?.current?.abilities.find((a) => a.id === c.id),
        ),
      }));
      break;
    case "triggerAbilityChoice":
      resultTitle = "先に解決するために選んだ能力";
      optionTitle = "先に解決できた能力";
      options = prompt.abilities.map((a) => ({ ...a, uid: abilityUid(a) }));
      break;
    case "damageReplacementChoice":
      resultTitle = "先に適用するために選んだダメージ置換効果";
      optionTitle = "先に適用できたダメージ置換効果";
      options = prompt.choices.map((c) => ({
        ...c,
        uid:
          c.kind === "oshi"
            ? p.oshiUid
            : c.kind === "support"
              ? c.supportUid
              : stackUid(c.holderStackId),
      }));
      break;
    case "reactiveSkill":
      resultTitle = `「${prompt.skillName}」の使用`;
      choice(prompt.skillName, p.oshiUid);
      break;
    case "effectConfirm":
      resultTitle = `「${prompt.label}」への回答`;
      choice(prompt.label, source);
      break;
    case "declareDice":
      resultTitle = "宣言したサイコロの目";
      choice("サイコロの目を宣言（1〜6）");
      break;
    case "jankenHand":
      resultTitle = "じゃんけんで出した手";
      choice("じゃんけんの手を選択");
      if (prompt.initiatorHand)
        choice(`先に選んだ手　${JANKEN_LABELS[prompt.initiatorHand]}`);
      break;
    default:
      return groups;
  }
  options.forEach((c) => choice(`${optionTitle}「${c.label}」`, c.uid));
  if (!decision || area.promptIndex) return groups;
  let uids: string[] = [],
    note: string | undefined;
  if ("uids" in decision) {
    uids = decision.uids;
    if (!uids.length) note = "選択なし";
  } else if ("handUid" in decision) uids = [decision.handUid];
  else if ("pos" in decision && decision.pos !== undefined) {
    const owner =
      "targetPlayer" in decision
        ? decision.targetPlayer
        : prompt.type === "cheerAssign"
          ? (prompt.targetPlayer ?? player)
          : player;
    uids =
      E.getStack(game.players[owner], decision.pos)?.cards.slice(0, 1) ?? [];
  } else if ("backIndex" in decision)
    uids = p.back[decision.backIndex]?.cards.slice(0, 1) ?? [];
  else if ("stackId" in decision) {
    const uid = stackUid(decision.stackId);
    if (uid) uids = [uid];
  } else if ("id" in decision) {
    const c = options.find((o) => o.id === decision.id);
    note = c?.label;
    if (c?.uid) uids = [c.uid];
  } else if ("redraw" in decision)
    note = decision.redraw ? "引き直す" : "そのまま";
  else if ("yes" in decision) note = decision.yes ? "はい" : "いいえ";
  else if ("use" in decision) note = decision.use ? "使用する" : "使用しない";
  else if ("hand" in decision) note = JANKEN_LABELS[decision.hand];
  else if ("value" in decision) note = String(decision.value);
  else if (decision.type === "resolvePlaceBackDone") note = "配置を終了";
  else if (decision.type === "concede") note = "投了";
  if (uids.length || note) groups.unshift(group(resultTitle, uids, note));
  return groups;
}

export function isReplayChoice(prompt: Prompt) {
  return (
    prompt.type !== "animationDelay" &&
    prompt.type !== "liveStart" &&
    prompt.type !== "setupReveal"
  );
}
