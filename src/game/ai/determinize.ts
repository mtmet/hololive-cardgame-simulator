// ============================================================
// determinization: 観測ビューから完全状態を再構成する
// 探索AIは候補手を実際に適用して評価するが、真の状態を使うと
// 隠し情報 (デッキ順・相手の手札・非公開ライフ) をリークする。
// そこで gameViewFor(state, seat) のビューを入力に、見えない領域を
// 「公開情報と矛盾しないランダムな完全状態」として再構成する。
//
// - 自分の非公開領域 (デッキ∪ホロパワー、ライフ∪エールデッキ):
//   中身の多重集合は既知・配置順だけが未知なので、プールを
//   シャッフルして再配置する。入力中の選択候補や付与待ちのカードは、
//   その領域から移すと選択が不正になるため所在・順序を保持する
// - 相手の非公開領域には、使用デッキから公開済みカードを除いた残りを割り当てる。
// ============================================================
import { getCard } from "../../data/loader";
import type { DeckList, GameState, HolomenStack, PlayerId } from "../types";
import { remainingOpponentCards } from "./inference";
import { shuffledBy } from "./types";

const isDebutHolomen = (cardId: string) => {
  const c = getCard(cardId);
  return c.cardType === "holomen" && c.bloomLevel === "Debut";
};
const isSetupBackHolomen = (cardId: string) => {
  const c = getCard(cardId);
  return (
    c.cardType === "holomen" &&
    (c.bloomLevel === "Debut" || c.bloomLevel === "Spot")
  );
};
const isAnyHolomen = (cardId: string) => getCard(cardId).cardType === "holomen";
const isSupportCard = (cardId: string) => getCard(cardId).cardType === "support";

function takeMatching<T>(
  pool: T[],
  predicates: readonly ((item: T) => boolean)[],
): T | undefined {
  for (const predicate of predicates) {
    const idx = pool.findIndex(predicate);
    if (idx >= 0) return pool.splice(idx, 1)[0];
  }
  return pool.shift();
}

/** 視点マスクが不透明にした位置だけを混ぜ、公開・閲覧中のカードは元の位置に保つ。 */
function redealAcross(zones: string[][], rng: () => number): void {
  const isHidden = (uid: string) => uid.startsWith("hidden:");
  const pool = shuffledBy(
    zones.flatMap((zone) => zone.filter(isHidden)),
    rng,
  );
  let offset = 0;
  for (const zone of zones) {
    for (let i = 0; i < zone.length; i++)
      if (isHidden(zone[i])) zone[i] = pool[offset++];
  }
}

/**
 * 自分の裏向きステージ(準備中)を含む非公開メインプールを再構成する。
 * センターにはDebut、バック/コラボにはDebut/Spot、サポート枠にはサポートを
 * 割り当てて盤面不変条件を保ちつつ、残りを山札・ホロパワーへ配置する。
 */
function redealSelfMainWithFaceDown(
  det: GameState,
  seat: PlayerId,
  faceDownStacks: { stack: HolomenStack; isCenter: boolean }[],
  rng: () => number,
): void {
  const self = det.players[seat];
  const isHidden = (uid: string) => uid.startsWith("hidden:");
  const allHiddenUids: string[] = [];
  for (const zone of [
    self.deck,
    self.holoPower,
    ...faceDownStacks.flatMap(({ stack }) => [stack.cards, stack.supports]),
  ]) {
    for (const uid of zone) if (isHidden(uid)) allHiddenUids.push(uid);
  }
  const pool = shuffledBy(
    allHiddenUids.map((uid) => ({
      cardId: det.uidToCard[uid],
      artwork: det.uidToArtwork[uid],
    })),
    rng,
  );
  const assignEntry = (
    uid: string,
    predicates: readonly ((cardId: string) => boolean)[],
  ) => {
    const picked = takeMatching(
      pool,
      predicates.map(
        (fn) => (entry: { cardId: string | undefined; artwork: string | undefined }) =>
          entry.cardId !== undefined && fn(entry.cardId),
      ),
    );
    if (!picked) return;
    if (picked.cardId !== undefined) det.uidToCard[uid] = picked.cardId;
    else delete det.uidToCard[uid];
    if (picked.artwork !== undefined) det.uidToArtwork[uid] = picked.artwork;
    else delete det.uidToArtwork[uid];
  };
  for (const { stack, isCenter } of faceDownStacks) {
    const cardPredicates = isCenter
      ? [isDebutHolomen, isAnyHolomen]
      : [isSetupBackHolomen, isAnyHolomen];
    for (const uid of stack.cards)
      if (isHidden(uid)) assignEntry(uid, cardPredicates);
    for (const uid of stack.supports)
      if (isHidden(uid)) assignEntry(uid, [isSupportCard]);
  }
  for (const zone of [self.deck, self.holoPower]) {
    for (const uid of zone) if (isHidden(uid)) assignEntry(uid, []);
  }
}

/**
 * 観測ビューの非公開領域を再構成した完全状態を返す (入力は変更しない)。
 * seat はビューの視点席 (gameViewFor に渡したものと同じ)。
 * 乱数は options.rng 系の自前RNGのみを使い、Math.random には触れない。
 */
export function determinize(
  view: GameState,
  seat: PlayerId,
  rng: () => number,
  opponentDeck: DeckList | undefined,
): GameState {
  if (!opponentDeck) throw new Error("CPUの探索に相手デッキが必要です。");
  const det = structuredClone(view);
  const self = det.players[seat];
  const opp = det.players[(1 - seat) as PlayerId];

  const selfFaceDown = [
    ...(self.center?.faceDown
      ? [{ stack: self.center, isCenter: true }]
      : []),
    ...(self.collab?.faceDown
      ? [{ stack: self.collab, isCenter: false }]
      : []),
    ...self.back
      .filter((st) => st.faceDown)
      .map((stack) => ({ stack, isCenter: false })),
  ];
  if (selfFaceDown.length > 0) {
    redealSelfMainWithFaceDown(det, seat, selfFaceDown, rng);
    redealAcross(
      [self.life, self.cheerDeck, ...selfFaceDown.map(({ stack }) => stack.yells)],
      rng,
    );
  } else {
    redealAcross([self.deck, self.holoPower], rng);
    redealAcross([self.life, self.cheerDeck], rng);
  }

  const remaining = remainingOpponentCards(
    det,
    (1 - seat) as PlayerId,
    opponentDeck,
  );
  const mainPool = shuffledBy(remaining.main, rng);
  const cheer = shuffledBy(remaining.cheer, rng).values();
  const assignMainMatching = (
    uid: string,
    predicates: readonly ((cardId: string) => boolean)[],
  ) => {
    if (det.uidToCard[uid] !== undefined) return;
    const cardId = takeMatching(mainPool, predicates);
    if (!cardId)
      throw new Error("相手の非公開領域の枚数とデッキ構成が一致しません。");
    det.uidToCard[uid] = cardId;
  };
  const assignMain = (uid: string) => assignMainMatching(uid, []);
  const assignYell = (uid: string) => {
    if (det.uidToCard[uid] !== undefined) return;
    const cardId = cheer.next().value;
    if (!cardId)
      throw new Error("相手の非公開領域の枚数とデッキ構成が一致しません。");
    det.uidToCard[uid] = cardId;
  };
  for (const uid of [...opp.life, ...opp.cheerDeck]) assignYell(uid);
  // ゲーム準備中の裏向きステージにはホロメン/サポート種別を合わせて割り当てる
  const oppFaceDown = [
    ...(opp.center?.faceDown ? [{ stack: opp.center, isCenter: true }] : []),
    ...(opp.collab?.faceDown ? [{ stack: opp.collab, isCenter: false }] : []),
    ...opp.back
      .filter((st) => st.faceDown)
      .map((stack) => ({ stack, isCenter: false })),
  ];
  for (const { stack, isCenter } of oppFaceDown) {
    const cardPredicates = isCenter
      ? [isDebutHolomen, isAnyHolomen]
      : [isSetupBackHolomen, isAnyHolomen];
    for (const uid of stack.cards) assignMainMatching(uid, cardPredicates);
    for (const uid of stack.supports) assignMainMatching(uid, [isSupportCard]);
    for (const uid of stack.yells) assignYell(uid);
  }
  for (const uid of [...opp.deck, ...opp.hand, ...opp.holoPower])
    assignMain(uid);
  // 領域から取り出し済みのままプロンプトに保留されているuid
  // (ライフ損失でshift済みのcheerAssign等)。相手のものは識別子が無いので補う
  for (const prompt of det.prompts) {
    if (prompt.type === "cheerAssign") assignYell(prompt.yellUid);
    else if (prompt.type === "effectAttach") assignMain(prompt.uid);
    else if (prompt.type === "effectPickCard")
      for (const uid of prompt.uids)
        (prompt.from === "cheer" ? assignYell : assignMain)(uid);
  }
  return det;
}
