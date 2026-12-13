import { useId, useRef, type ReactNode } from "react";
import { getCard } from "../../data/loader";
import { CardDescription } from "./CardDescription";
import { CardView } from "./CardView";
import { useModalFocus } from "../common/useModalFocus";

export function CardPreviewContent({
  cardId,
  artworkKey,
  titleId,
  showRarity = true,
  onClose,
  closeLabel = "拡大表示を閉じる",
  children,
}: {
  cardId: string;
  artworkKey?: string;
  titleId?: string;
  showRarity?: boolean;
  onClose: () => void;
  closeLabel?: string;
  children?: ReactNode;
}) {
  const card = getCard(cardId);
  return (
    <div className="db-card-preview-dialog card-preview-dialog-with-details">
      <button
        type="button"
        className="db-card-preview-close"
        aria-label={closeLabel}
        onClick={onClose}
        data-modal-initial-focus
      >
        <span aria-hidden="true" />
      </button>
      <div className="card-preview-scroll">
        <div className="card-preview-body">
          <CardView
            cardId={cardId}
            artworkKey={artworkKey}
            size="lg"
            className="db-card-preview-card"
          />
          <div className="card-preview-details">
            <CardDescription
              card={card}
              artworkKey={artworkKey}
              showRarity={showRarity}
            />
            {children}
          </div>
        </div>
        <div className="db-card-preview-meta">
          {titleId && <strong id={titleId}>{card.name}</strong>}
          <span>{cardId}</span>
        </div>
      </div>
    </div>
  );
}

export function ArtworkPreviewDialog({
  cardId,
  artworkKey,
  onClose,
  view = "deck",
}: {
  cardId: string;
  artworkKey?: string;
  view?: "deck" | "replay";
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useModalFocus(dialogRef, { onEscape: onClose });
  return (
    <dialog
      ref={dialogRef}
      className="db-card-preview db-artwork-preview"
      aria-label={view === "replay" ? getCard(cardId).name : undefined}
      aria-labelledby={view === "deck" ? titleId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <CardPreviewContent
        cardId={cardId}
        artworkKey={artworkKey}
        titleId={view === "deck" ? titleId : undefined}
        showRarity={view === "deck"}
        onClose={onClose}
      />
    </dialog>
  );
}
