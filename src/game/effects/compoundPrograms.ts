import type { CardFilter, Cond, Op } from "./types";
import { normalizeText } from "./normalization";

const when = (cond: Cond, ...then: Op[]): Op => ({ t: "if", cond, then });
const pay = (label: string, cost: Op, ...then: Op[]): Op => ({
  t: "optionalCost",
  cost: [cost],
  then,
  label,
});
const oshi = (name: string): Cond => ({ c: "oshiIs", names: [name] });
const centerMatchesOshi: Cond = {
  c: "stageHas",
  pos: "center",
  filter: { sameNameAsOshi: true },
};
const lessYell: Cond = { c: "stageYellVsOpp", mode: "less" };
const search = (filter: CardFilter, nMax = 1): Op => ({
  t: "searchDeck",
  filter,
  nMax,
  dest: "hand",
});
const shuffle: Op = { t: "shuffleDeck" };
const draw = (n: number): Op => ({ t: "draw", n });
const power = (n: number): Op => ({ t: "holoPowerFromDeck", n });
const plus = (value: number): Op => ({ t: "artPlus", value });
const special = (dmg: number): Op => ({
  t: "special",
  target: "chooseOppAny",
  dmg,
});
const boost = (name: string, value = 20): Op => ({
  t: "turnArtPlus",
  target: "allOwn",
  filter: { names: [name] },
  value,
});
const holoCost: Op = { t: "archiveHoloPowerAny", min: 1, max: 2 };
const holoLabel = "ホロパワー1〜2枚をアーカイブしますか？";
const perMilled: Op = { t: "artPlusPer", per: "milled", value: 50 };

// 複数の文で選択・コスト・処理順が結びつく本文は、文分割する前に照合する。
const programs = new Map<string, Op[]>();
function key(text: string) {
  return normalizeText(text)
    .replace(/^このカードは、[^。]+使えない。/, "")
    .replace(/^(?:\[(?:ターンに1回|ゲームに1回|[^\]]*ポジション限定)\])+/, "")
    .replace(
      /自分の(?:ブルームエフェクト「[^」]+」|〈[^〉]+〉)はターンに1回しか使えない。?$/,
      "",
    )
    .replace(/。$/, "")
    .trim();
}
function define(text: string, ...ops: Op[]) {
  programs.set(key(text), ops);
}
export function parseCompoundProgram(text: string): Op[] | undefined {
  const ops = programs.get(key(text));
  return ops && structuredClone(ops);
}
define(
  "[ターンに1回]自分のアーカイブの[緑青黄]エールすべてを自分のセンターホロメンに送る。自分のステージにエールが10枚以上あるなら、このターンの間、自分のステージの〈アユンダ・リス〉全員のアーツ+50。",
  {
    t: "cheerFromArchive",
    n: 99,
    target: "ownCenter",
    colors: ["緑", "青", "黄"],
  },
  when({ c: "stageYellCountAtLeast", n: 10 }, boost("アユンダ・リス", 50)),
);
define(
  "[ゲームに1回]自分のセンターが2nd〈アキ・ローゼンタール〉なら、お互いの#恐竜を持つツールが付いていない[センターホロメンとコラボホロメン]に特殊ダメージ100を与える。ただし、この能力でダウンしてもライフは減らない。",
  when(
    {
      c: "stageHas",
      pos: "center",
      filter: { names: ["アキ・ローゼンタール"], bloomLevel: "2nd" },
    },
    {
      t: "special",
      target: "allFrontBoth",
      dmg: 100,
      noLife: true,
      filter: { withoutAttachment: { kind: "ツール", tag: "恐竜" } },
    },
  ),
);
define(
  "[ターンに1回]自分の#ReGLOSSを持つコラボホロメンがいるなら、この能力でホロパワーからアーカイブしたカードの中から1枚を手札に加える。",
  when(
    { c: "stageHas", pos: "collab", filter: { tag: "ReGLOSS" } },
    { t: "recoverPaidHoloPower" },
  ),
);
define(
  "[ターンに1回]自分のデッキを3枚引く。その後、このターンに自分が〈限界飯〉を使っていないなら、自分の手札2枚をアーカイブする。",
  draw(3),
  when(
    { c: "not", inner: { c: "usedCardNameThisTurn", names: ["限界飯"] } },
    { t: "archiveHand", n: 2 },
  ),
);
define(
  "[ターンに1回]相手のエールデッキの上から2枚を相手のホロメン1人に送る。この能力で送ったエール1枚につき、自分のデッキを1枚引く。",
  { t: "sendOppYell", n: 2, drawPerSent: true },
);
define(
  "[ゲームに1回]相手のステージのホロメン1人を選ぶ。選んだホロメンに、そのホロメンのエール1枚につき、特殊ダメージ30を与える。",
  { t: "chooseBind", scope: "opp" },
  { t: "special", dmg: 30, scaleBy: { kind: "boundYell" }, target: "bound" },
);
define(
  "[センターポジション限定][ターンに1回]このアーツを使った後、同じアーツをもう1回使える。",
  { t: "repeatAfterArt", different: false },
);
define(
  "自分が後攻で最初のターンなら、自分のデッキから、［1st〈獅白ぼたん〉と〈獅白ぼたんのアケコン〉］1枚ずつを公開し、手札に加える。そしてデッキをシャッフルする。",
  when(
    { c: "secondPlayerFirstTurn" },
    search({ names: ["獅白ぼたん"], bloomLevel: "1st" }),
    search({ names: ["獅白ぼたんのアケコン"] }),
    shuffle,
  ),
);
define(
  "このアーツでダメージを与えた時、前の相手のターンに自分のホロメンがダウンしていたなら、このアーツの対象のホロメンをお休みさせてバックポジションに移動させる。そのホロメンは次の相手のリセットステップでアクティブにならない。",
  { t: "restDamagedTarget" },
);
define(
  "このアーツを使った後、このホロメンが持つ異なるアーツ名のアーツをもう1回使える。",
  { t: "repeatAfterArt", different: true },
);
define(
  "このアーツがこのターンに使う3回目のアーツなら、このアーツ+50。4回目のアーツなら、かわりに、このアーツ+70し、自分のデッキの上から1枚をホロパワーにする。",
  {
    t: "ifElse",
    cond: { c: "artUseNumber", n: 4 },
    then: [plus(70), power(1)],
    else: [when({ c: "artUseNumber", n: 3 }, plus(50))],
  },
);
define(
  "自分のステージに〈ハコス・ベールズ〉がいるなら、このホロメンのアーツに必要な無色-1。",
  when(
    { c: "stageHas", filter: { names: ["ハコス・ベールズ"] } },
    { t: "turnCostMod", target: "self", artCostless: 1 },
  ),
);
define(
  "このターンの間、自分のSP推しスキル「幸運兎」の[ホロパワー：-3]を[ホロパワー：-1]に変更する。",
  { t: "setOshiCost", name: "幸運兎", from: 3, cost: 1 },
);
define(
  "サイコロを3回振る。出た目の合計数が15以上なら、手札が7枚になるまで、自分のデッキを引く。",
  {
    t: "dice",
    rolls: 3,
    branches: [],
    sumAtLeast: { n: 15, ops: [{ t: "drawUntil", n: 7 }] },
  },
);
define(
  "自分の推しホロメンが〈IRyS〉なら、自分のデッキの上から2枚をホロパワーにする。その後、自分のホロパワーを見る。その中から2枚を手札に加える。そしてホロパワーをシャッフルする。",
  when(oshi("IRyS"), power(2)),
  {
    t: "lookTop",
    source: "holo",
    n: 99,
    pickFilter: { any: true },
    pickMax: 2,
    pickDest: "hand",
    rest: "shuffle",
  },
);
define(
  "自分のアーカイブの[マスコットとファン]合計2枚を選び、自分の〈IRyS〉に割り振って付けられる。",
  {
    t: "moveArchive",
    filter: { alt: [{ kind: "マスコット" }, { kind: "ファン" }] },
    min: 2,
    max: 2,
    dest: "attach",
    attachTargetNames: ["IRyS"],
    optional: true,
  },
);
define(
  "このアーツで相手のホロメンをダウンさせた時、与えたダメージが300以上なら、自分のデッキの上から4枚をホロパワーにする。",
  when({ c: "artDowned", minDamage: 300 }, power(4)),
);
define(
  "自分のエールデッキの上から1枚を自分の#ID1期生を持つBuzzホロメンに送る。このホロメンに[緑青黄]エールが合計10枚以上付いているなら、このアーツ+200。",
  {
    t: "cheerFromTop",
    target: "chooseOwn",
    filter: { tag: "ID1期生", buzz: true },
    n: 1,
  },
  when({ c: "selfYellCount", colors: ["緑", "青", "黄"], n: 10 }, plus(200)),
);
define(
  "このホロメンのエール1枚をアーカイブできる:自分のデッキの上から4枚を見る。その中から、〈アユンダ・リス〉1枚を公開し、手札に加える。そして残ったカードを好きな順でデッキの下に戻す。",
  pay(
    "エール1枚をアーカイブしますか？",
    { t: "archiveSelfYell", n: 1 },
    {
      t: "lookTop",
      source: "deck",
      n: 4,
      pickFilter: { names: ["アユンダ・リス"] },
      pickMax: 1,
      pickDest: "hand",
      revealPick: true,
      rest: "bottom",
      restOrder: true,
    },
  ),
);
define(
  "このホロメンに[緑青黄]エールが付いているなら、自分のデッキを2枚引く。",
  when(
    {
      c: "and",
      inner: [
        { c: "selfHasYell", color: "緑", n: 1 },
        { c: "selfHasYell", color: "青", n: 1 },
        { c: "selfHasYell", color: "黄", n: 1 },
      ],
    },
    draw(2),
  ),
);
define(
  "[センターポジション限定]このホロメンのエールすべてをアーカイブする。自分のデッキを2枚引き、自分のデッキの上から2枚をホロパワーにする。自分のアーカイブのエール2枚を#ID1期生を持つホロメン1人に送る。",
  { t: "archiveSelfYell", n: 99, all: true },
  draw(2),
  power(2),
  {
    t: "cheerFromArchive",
    target: "chooseOwn",
    n: 2,
    filter: { tag: "ID1期生" },
    sameTarget: true,
  },
);
define(
  "自分のホロパワー1～2枚をアーカイブできる:アーカイブしたホロパワー1枚につき、自分のデッキから、〈牛丼〉1枚を公開し、手札に加える。そしてデッキをシャッフルする。",
  pay(
    holoLabel,
    holoCost,
    {
      t: "ifElse",
      cond: { c: "milledAtLeast", n: 2 },
      then: [search({ names: ["牛丼"] }, 2)],
      else: [search({ names: ["牛丼"] })],
    },
    shuffle,
  ),
);
define(
  "自分の推しホロメンが〈姫森ルーナ〉なら、自分のアーカイブの〈ルーナイト〉1～2枚を選び、自分の〈姫森ルーナ〉に割り振って付けられる。",
  when(oshi("姫森ルーナ"), {
    t: "moveArchive",
    filter: { names: ["ルーナイト"] },
    dest: "attach",
    min: 1,
    max: 2,
    attachTargetNames: ["姫森ルーナ"],
    optional: true,
  }),
);
define(
  "自分の手札のカード名に「パソコン」を含むアイテム1～2枚をアーカイブできる:アーカイブしたアイテム1枚につき、このアーツ+50。",
  pay(
    "「パソコン」を含むアイテム1〜2枚をアーカイブしますか？",
    {
      t: "archiveHand",
      n: 1,
      max: 2,
      filter: { kind: "アイテム", nameContains: "パソコン" },
    },
    perMilled,
  ),
);
define(
  "自分の推しホロメンが〈セシリア・イマーグリーン〉なら、このホロメンをお休みさせ、自分のデッキの上から2枚を見る。その中から、1枚を手札に加える。そして残ったカードをデッキの下に戻す。",
  when(
    oshi("セシリア・イマーグリーン"),
    { t: "restSelf" },
    {
      t: "lookTop",
      source: "deck",
      n: 2,
      pickFilter: { any: true },
      pickMax: 1,
      pickDest: "hand",
      rest: "bottom",
    },
  ),
);
define(
  "このターンにステージに出た#FLOW GLOWを持つDebutホロメン1人を選ぶ。前の相手のターンに、自分の#FLOW GLOWを持つホロメンがダウンしていたなら、選んだホロメンを手札のホロメンを使ってBloomできる。",
  {
    t: "chooseBind",
    scope: "own",
    filter: { tag: "FLOW GLOW", bloomLevel: "Debut", enteredThisTurn: true },
  },
  when(
    { c: "downedLastOppTurn", filter: { tag: "FLOW GLOW" } },
    {
      t: "effectBloom",
      targetBound: true,
      filter: { enteredThisTurn: true },
      optional: true,
      source: "hand",
    },
  ),
);
define(
  "自分のエールデッキの上から1枚をこのターンにBloomした#FLOW GLOWを持つホロメンに送る。",
  {
    t: "cheerFromTop",
    n: 1,
    target: "chooseOwn",
    filter: { tag: "FLOW GLOW", bloomedThisTurn: true },
  },
);
define(
  "自分が後攻で最初のターンなら、自分のデッキから、［2nd〈アキ・ローゼンタール〉とツール］1枚ずつを公開し、手札に加える。そしてデッキをシャッフルする。",
  when(
    { c: "secondPlayerFirstTurn" },
    search({ names: ["アキ・ローゼンタール"], bloomLevel: "2nd" }),
    search({ kind: "ツール" }),
    shuffle,
  ),
);
define(
  "自分の手札1枚をアーカイブし、自分のデッキを1枚引く。",
  { t: "archiveHand", n: 1 },
  draw(1),
);
define(
  "自分のデッキから、[〈金時〉と〈マグチ〉と〈みこだにぇー〉と〈35P〉]合計2枚を公開し、手札に加える。そしてデッキをシャッフルする。",
  search({ names: ["金時", "マグチ", "みこだにぇー", "35P"] }, 2),
  shuffle,
);
define(
  "自分のセンターが自分の推しホロメンと同じカード名なら、自分のデッキを1枚引く。",
  when(centerMatchesOshi, draw(1)),
);
define(
  "自分の手札が自分のステージのエールの枚数と同じになるまで、自分のデッキを引く。",
  { t: "drawUntil", n: "stageYell" },
);
define(
  "自分のホロパワーが5枚以上あるなら、自分のデッキを2枚引き、手札1枚をホロパワーにする。自分のブルームエフェクト「湧き出る知識」はターンに1回しか使えない。",
  when({ c: "holoPowerAtLeast", n: 5 }, draw(2), {
    t: "handToHoloPower",
    n: 1,
  }),
);
define(
  "自分のホロパワー1～2枚をアーカイブできる:アーカイブしたホロパワー1枚につき、このアーツ+50。",
  pay(holoLabel, holoCost, perMilled),
);
define(
  "自分の手札のサポート2枚をアーカイブできる:自分のデッキから、〈シオリ・ノヴェラ〉1枚を公開し、手札に加える。そしてデッキをシャッフルする。",
  pay(
    "サポート2枚をアーカイブしますか？",
    { t: "archiveHand", n: 2, supportOnly: true },
    search({ names: ["シオリ・ノヴェラ"] }),
    shuffle,
  ),
);
define(
  "自分のアーカイブのエール1～2枚を自分の推しホロメンと同じカード名の#Adventを持つホロメン1人に送れる。",
  {
    t: "cheerFromArchive",
    n: 1,
    max: 2,
    optional: true,
    target: "chooseOwn",
    filter: { tag: "Advent", sameNameAsOshi: true },
    sameTarget: true,
  },
);
define(
  "自分のセンターが自分の推しホロメンと同じカード名なら、相手のホロメン1人に特殊ダメージ30を与える。",
  when(centerMatchesOshi, special(30)),
);
define(
  "相手のHPが100以上減っているバックホロメン1人を選ぶ。選んだホロメンと相手のセンターホロメンを交代させる。",
  { t: "swapCenter", side: "opp", filter: { damagedAtLeast: 100 } },
);
define(
  "[センターポジション限定]自分のライフが初期ライフから4以上減っているなら、相手のセンターホロメンのエール1枚をエールデッキの下に戻す。戻したなら、自分のエールデッキの上から1枚をこのホロメンに送る。",
  when(
    { c: "lifeLostAtLeast", n: 4 },
    { t: "oppYellToCheerBottom", scope: "center", n: 1 },
    when(
      { c: "pickedAtLeast", n: 1 },
      { t: "cheerFromTop", n: 1, target: "self" },
    ),
  ),
);
define(
  "自分のライフが初期ライフから4以上減っているなら、このアーツ+60。6以上減っているなら、かわりに、このアーツ+100。",
  {
    t: "ifElse",
    cond: { c: "lifeLostAtLeast", n: 6 },
    then: [plus(100)],
    else: [when({ c: "lifeLostAtLeast", n: 4 }, plus(60))],
  },
);
define(
  "[センターポジション限定]このターンにこのホロメンがBloomしていたなら、このアーツ+70。",
  when(
    { c: "stageHas", filter: { sourceOnly: true, bloomedThisTurn: true } },
    plus(70),
  ),
);
define(
  "相手のステージのホロメン全員が、相手の推しホロメンと異なる色を持つなら、相手のホロメン1人に特殊ダメージ50を与える。",
  when(
    { c: "oppStageAll", filter: { diffColorFromOwnerOshi: true } },
    special(50),
  ),
);
define(
  "自分のアーカイブの#FLOW GLOWを持つホロメン1枚を手札に戻せる。戻したなら、相手は、自身のデッキを1枚引く。自分のブルームエフェクト「お金取るで？」はターンに1回しか使えない。",
  {
    t: "moveArchive",
    filter: { kind: "holomen", tag: "FLOW GLOW" },
    dest: "hand",
    optional: true,
    min: 1,
    max: 1,
  },
  when({ c: "pickedAtLeast", n: 1 }, { t: "oppDraw", n: 1 }),
);
define(
  "自分のデッキから、ギフトを持つホロメン1～3枚をアーカイブする。そしてデッキをシャッフルする。",
  {
    t: "searchDeck",
    filter: { kind: "holomen", hasGift: true },
    nMax: 3,
    dest: "archive",
  },
  shuffle,
);
define(
  "自分のアーカイブのギフトを持つホロメン20枚をデッキに戻してシャッフルできる:相手のライフ-1。",
  pay(
    "ギフトを持つホロメン20枚をデッキに戻しますか？",
    {
      t: "moveArchive",
      filter: { kind: "holomen", hasGift: true },
      min: 20,
      max: 20,
      dest: "deck",
    },
    shuffle,
    { t: "oppLifeMinus", n: 1 },
  ),
);
define(
  "自分が後攻で最初のターンなら、自分のデッキから、〈鈴鳴つづり〉2枚を公開し、手札に加える。そしてデッキをシャッフルする。さらに、相手のエールデッキの上から1枚を相手のホロメンに送る。",
  when(
    { c: "secondPlayerFirstTurn" },
    search({ names: ["鈴鳴つづり"] }, 2),
    shuffle,
    { t: "sendOppYell", n: 1 },
  ),
);
define(
  "相手のエールデッキの上から1枚を相手のホロメンに送れる:この能力でエールを送られたホロメンに特殊ダメージ30を与える。自分のブルームエフェクト「どんどん届けちゃいますよ？」はターンに1回しか使えない。",
  pay(
    "相手のホロメンにエールを送りますか？",
    { t: "sendOppYell", n: 1 },
    { t: "special", target: "bound", dmg: 30 },
  ),
);
define("相手のアーカイブのエール1～3枚を相手のホロメン1人に送る。", {
  t: "sendOppYell",
  n: 1,
  max: 3,
});
define(
  "自分のステージのエールの枚数が相手より少ないなら、自分のステージのホロメン1人を選ぶ。このターンの間、選んだホロメンのアーツ+30。",
  when(lessYell, { t: "turnArtPlus", target: "chooseOwn", value: 30 }),
);
define(
  "相手のステージにエールが5枚以上あるなら、このアーツ+50。相手のステージのエールが7枚以上あるなら、かわりに、このアーツ+80。",
  {
    t: "ifElse",
    cond: { c: "oppStageYellCountAtLeast", n: 7 },
    then: [plus(80)],
    else: [when({ c: "oppStageYellCountAtLeast", n: 5 }, plus(50))],
  },
);
define(
  "このホロメンに重なっているホロメンが0枚なら、相手のコラボホロメンかバックホロメン1人に特殊ダメージ30を与える。",
  when(
    { c: "stackedEq", n: 0 },
    {
      t: "special",
      dmg: 30,
      target: "chooseOppAny",
      filter: { anyOf: [{ position: "collab" }, { position: "back" }] },
    },
  ),
);
define(
  "サイコロを1回振る。1なら、自分のデッキから、1stホロメン1枚を公開し、手札に加える。1以外なら、自分のデッキから、エクストラを持つDebutホロメン1枚を公開し、手札に加える。そしてデッキをシャッフルする。",
  {
    t: "dice",
    rolls: 1,
    branches: [
      {
        cond: { eq: [1] },
        ops: [search({ kind: "holomen", bloomLevel: "1st" })],
      },
      {
        cond: { ne: [1] },
        ops: [search({ kind: "holomen", bloomLevel: "Debut", hasExtra: true })],
      },
    ],
  },
  shuffle,
);
define(
  "このカードは、自分の推しホロメンが〈アユンダ・リス〉でなければ使えない。以下の能力から1つを選んで使う。■相手のアーカイブのエール以外のカードを1枚選ぶ。選んだカードを相手のデッキの下に戻す。■相手は、自身のステージのツール1枚をアーカイブする。自分の〈アユンダモード〉はターンに1回しか使えない。",
  {
    t: "chooseOps",
    label:
      "相手のアーカイブからデッキの下に戻しますか？（いいえで相手がツールをアーカイブ）",
    thenOps: [{ t: "oppArchiveToBottom" }],
    elseOps: [{ t: "oppDiscardTool" }],
  },
);
define(
  "自分のアーカイブのファン1～2枚を選び、自分のホロメンに割り振って付ける。その後、自分のステージにファンが3枚以上あるなら、相手のセンターホロメンに特殊ダメージ50を与える。",
  {
    t: "moveArchive",
    filter: { kind: "ファン" },
    min: 1,
    max: 2,
    dest: "attach",
  },
  when(
    { c: "stageAttachedCountAtLeast", kinds: ["ファン"], n: 3 },
    { t: "special", target: "oppCenter", dmg: 50 },
  ),
);
define(
  "このカードは、自分のステージのホロメン全員が#アソビ★まわり隊を持つホロメンでなければ使えない。自分のデッキを2枚引く。自分のステージのエールの枚数が相手より少ないなら、相手のホロメン1人に特殊ダメージ20を与える。",
  draw(2),
  when(lessYell, special(20)),
);
define(
  "自分のステージのホロメン1人を選ぶ。このターンの間、選んだホロメンのアーツ+20。その後、自分のステージに同じカード名の[Debutと1stと2nd]ホロメンがいるなら、自分のデッキを2枚引く。",
  { t: "turnArtPlus", target: "chooseOwn", value: 20 },
  when({ c: "sameNameBloomSet" }, draw(2)),
);
define(
  "このカードは、自分の推しホロメンが〈音乃瀬奏〉でなければ使えない。このターンの間、自分のステージの〈音乃瀬奏〉全員のアーツ+20。その後、自分のアーカイブのエール1～3枚を選び、自分の〈音乃瀬奏〉に割り振って送る。この能力でエールを送られたホロメン1人につき、自分のデッキを1枚引く。",
  boost("音乃瀬奏"),
  {
    t: "cheerFromArchive",
    n: 1,
    max: 3,
    target: "chooseOwn",
    filter: { names: ["音乃瀬奏"] },
  },
  { t: "drawPerRecipient" },
);
define(
  "このカードは、自分の推しホロメンが〈獅白ぼたん〉でなければ使えない。このターンの間、自分のステージの〈獅白ぼたん〉全員のアーツ+20し、自分のステージの〈獅白ぼたん〉がアーツダメージで相手のセンターホロメンをダウンさせた時、相手は、自身のバックホロメン1人を選ぶ。選んだホロメンと相手のセンターホロメンを交代させる。",
  boost("獅白ぼたん"),
  { t: "swapOnCenterDown", name: "獅白ぼたん" },
);
define(
  "このカードは、自分の推しホロメンが〈儒烏風亭らでん〉でなければ使えない。自分のデッキを2枚引き、手札1枚をホロパワーにする。その後、自分のアーカイブに#文化を持つサポートが3枚以上あるなら、自分のエールデッキの上から1枚を自分の#ReGLOSSを持つホロメンに送る。",
  draw(2),
  { t: "handToHoloPower", n: 1 },
  when(
    { c: "archiveHas", filter: { tag: "文化", kind: "サポート" }, n: 3 },
    {
      t: "cheerFromTop",
      target: "chooseOwn",
      filter: { tag: "ReGLOSS" },
      n: 1,
    },
  ),
);
define(
  "このカードは、自分の推しホロメンが〈儒烏風亭らでん〉でなければ使えない。自分のデッキの上から1枚をホロパワーにする。自分の〈儒烏風亭らでんの美術館巡り〉はターンに1回しか使えない。",
  power(1),
);
define(
  "このカードは、前の相手のターンに自分のホロメンがダウンしていなければ使えない。自分のセンターホロメンを選ぶ。次の相手のパフォーマンスステップが開始する時、自分のコラボホロメンがいるなら、選んだホロメンをお休みさせてバックポジションに移動させる。そのホロメンは、次の自分のリセットステップでアクティブにならない。",
  { t: "schedulePerformance", effect: "restCenter" },
);
define(
  "このカードは、自分の推しホロメンが〈アユンダ・リス〉でなければ使えない。自分のデッキを4枚引く。次の自分のパフォーマンスステップが開始する時、自分の手札2枚をアーカイブする。",
  draw(4),
  { t: "schedulePerformance", effect: "discard", n: 2 },
);
define(
  "このカードは、自分の推しホロメンが〈一条莉々華〉で、自分のライフが初期ライフから7以上減っていなければ使えない。相手は、自身のホロパワーの上から2枚をアーカイブする。その後、自分のデッキの上から2枚をホロパワーにする。",
  { t: "oppArchiveHoloPower", n: 2 },
  power(2),
);
