import { ArtworkPreviewDialog } from "../cards/ArtworkPreviewDialog";
import { useRef, useState } from "react";
import { getCard } from "../../data/loader";
import type { GameAction } from "../../game/actions";
import type { GameState } from "../../game/types";
import { CardView } from "../cards/CardView";
import { CloseIcon } from "../cards/CardPreviewButton";
import { useModalFocus } from "../common/useModalFocus";
import {
  areaGroups,
  zoneLabel,
  type ReplayArea,
  type ReplayCard,
} from "./replayAreas";

export function ReplayAreaDialog({
  game,
  area,
  decision,
  onClose,
}: {
  game: GameState;
  area: ReplayArea;
  decision?: GameAction;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState<ReplayCard | null>(null);
  useModalFocus(ref, { onEscape: onClose });
  const title = `${game.players[area.player].name}の${zoneLabel(area.zone)}`;
  return (
    <>
      <dialog
        ref={ref}
        className="replay-area-dialog"
        aria-label={title}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const r = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < r.left ||
            event.clientX >= r.right ||
            event.clientY < r.top ||
            event.clientY >= r.bottom
          )
            onClose();
        }}
      >
        <header>
          <h2>{title}</h2>
          <button
            type="button"
            className="game-icon-button"
            aria-label="閉じる"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="replay-area-body">
          {areaGroups(game, area, decision).map((g, i) => (
            <section key={i}>
              <h3>
                {g.title}
                {g.cards.length > 0 && `（${g.cards.length}枚）`}
              </h3>
              {g.note && <p>{g.note}</p>}
              {g.cards.length > 0 ? (
                <ol>
                  {g.cards.map((c, i) => (
                    <li key={i}>
                      <button
                        className="replay-area-card"
                        aria-label={`${g.numbered ? `${i + 1}番、` : ""}${c.position ? c.position + "の" : ""}${getCard(c.cardId).name}を拡大`}
                        onClick={() => setZoom(c)}
                      >
                        <CardView
                          cardId={c.cardId}
                          artworkKey={c.artworkKey}
                          lazy
                        />
                        {c.position && (
                          <span className="replay-card-position">
                            {c.position}
                          </span>
                        )}
                        {g.numbered && (
                          <span
                            className="replay-card-order"
                            aria-hidden="true"
                          >
                            {i + 1}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                !g.note && area.zone !== "choice" && <p>カードはありません。</p>
              )}
            </section>
          ))}
        </div>
      </dialog>
      {zoom && (
        <ArtworkPreviewDialog
          cardId={zoom.cardId}
          artworkKey={zoom.artworkKey}
          view="replay"
          onClose={() => setZoom(null)}
        />
      )}
    </>
  );
}
