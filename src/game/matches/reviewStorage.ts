import type { MatchReview } from "./review";

export type ReviewSummary = Pick<
  MatchReview,
  "matchId" | "startedAt" | "players" | "winner" | "viewer"
>;
type ReviewKey = [string, MatchReview["viewer"]];

async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("hololive-cardgame.match-history", 1);
    request.onupgradeneeded = () => {
      for (const name of ["reviews", "summaries"])
        request.result.createObjectStore(name, {
          keyPath: ["matchId", "viewer"],
        });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveMatchReview(review: MatchReview): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(["reviews", "summaries"], "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore("reviews");
      const existing = store.getKey([review.matchId, review.viewer]);
      existing.onsuccess = () => {
        if (existing.result !== undefined) return;
        store.add(review);
        const { matchId, startedAt, players, viewer, winner } = review;
        tx.objectStore("summaries").add({
          matchId,
          startedAt,
          players,
          viewer,
          winner,
        } satisfies ReviewSummary);
      };
    });
  } finally {
    db.close();
  }
}

async function read<T>(
  store: string,
  query: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = query(db.transaction(store).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function listMatchReviews(): Promise<ReviewSummary[]> {
  const summaries = await read<ReviewSummary[]>("summaries", (s) => s.getAll());
  return summaries.sort((a, b) => b.startedAt - a.startedAt);
}

export async function loadMatchReview(key: ReviewKey): Promise<MatchReview> {
  const review = await read<MatchReview | undefined>("reviews", (s) =>
    s.get(key),
  );
  if (!review) throw new Error("対戦履歴が見つかりません。");
  return review;
}
