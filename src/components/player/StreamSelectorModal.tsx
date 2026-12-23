import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SuyoriConnectClient } from "../../api/connectClient.ts";
import type {
  CanonicalMedia,
  EpisodeMetadata,
  RankedStreamOption,
} from "../../api/types.ts";
import { probeBrowserCapabilities } from "../../player/capabilities.ts";
import { useDelayedBusy } from "../../hooks/useDelayedBusy.ts";
import { RefreshIcon, XIcon } from "../../ui/Icons.tsx";
import {
  formatEpisodeCode,
  formatTimestamp,
  primaryTitle,
} from "../../ui/mediaHelpers.ts";
import { Modal } from "../../ui/Modal.tsx";
import { StreamRow } from "./StreamRow.tsx";

export interface StreamSelectorModalProps {
  open: boolean;
  client: SuyoriConnectClient;
  profileId: string;
  media: CanonicalMedia;
  episode?: EpisodeMetadata;
  selectedOptionId?: string;
  resumePositionSeconds?: number;
  onClose: () => void;
  onSelectOption: (option: RankedStreamOption, startFromBeginning: boolean) => void;
}

type FilterId =
  | "4k"
  | "1080p"
  | "cached"
  | "dual"
  | "hdr"
  | "nodv"
  | "subbed"
  | "direct";

const CHIPS: ReadonlyArray<{
  id: FilterId;
  label: string;
  match: (o: RankedStreamOption) => boolean;
}> = [
  { id: "4k", label: "4K", match: (o) => (o.height ?? 0) >= 2160 },
  {
    id: "1080p",
    label: "1080p",
    match: (o) => (o.height ?? 0) >= 1080 && (o.height ?? 0) < 2160,
  },
  {
    id: "cached",
    label: "Cached",
    match: (o) =>
      o.availability === "AVAILABILITY_STATE_INSTANT_CACHED" ||
      o.availability === "AVAILABILITY_STATE_ON_DEMAND_STREAMABLE",
  },
  { id: "dual", label: "Dual Audio", match: (o) => Boolean(o.dualAudio) },
  {
    id: "hdr",
    label: "HDR",
    match: (o) =>
      o.hdrProfile === "HDR_PROFILE_HDR10" ||
      o.hdrProfile === "HDR_PROFILE_HDR10_PLUS" ||
      o.hdrProfile === "HDR_PROFILE_DOLBY_VISION" ||
      o.hdrProfile === "HDR_PROFILE_HLG",
  },
  {
    id: "nodv",
    label: "No DV",
    match: (o) =>
      o.hdrProfile !== "HDR_PROFILE_DOLBY_VISION" ||
      o.dolbyVisionProfile === "DOLBY_VISION_PROFILE_DV_HDR10",
  },
  {
    id: "subbed",
    label: "Subbed",
    match: (o) =>
      (o.subtitleLanguages?.length ?? 0) > 0 ||
      (o.badges ?? []).some((b) => b.toLowerCase().includes("ass")),
  },
  {
    id: "direct",
    label: "Direct Play",
    match: (o) =>
      o.predictedMode === "DELIVERY_MODE_DIRECT_REDIRECT" ||
      o.predictedMode === "DELIVERY_MODE_DIRECT_STREAM",
  },
];

export function StreamSelectorModal({
  open,
  client,
  profileId,
  media,
  episode,
  selectedOptionId,
  resumePositionSeconds,
  onClose,
  onSelectOption,
}: StreamSelectorModalProps) {
  const [options, setOptions] = useState<RankedStreamOption[]>([]);
  const [activeFilters, setActiveFilters] = useState<Set<FilterId>>(new Set());
  const [startFromBeginning, setStartFromBeginning] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const canonicalMediaId = media.ref?.canonicalId ?? "";
  const canonicalEpisodeId = episode?.episodeRef?.canonicalEpisodeId;

  const load = useCallback(
    async (bypassDiscoveryCache = false) => {
      if (!open || !canonicalMediaId) return;
      reqRef.current?.abort();
      const controller = new AbortController();
      reqRef.current = controller;
      setLoading(true);
      setError(null);
      try {
        const probed = await probeBrowserCapabilities();
        if (controller.signal.aborted) return;
        const res = await client.playback.listPlaybackOptions(
          {
            profileId,
            canonicalMediaId,
            canonicalEpisodeId,
            client: probed.capabilities,
            bypassDiscoveryCache,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const eligible = (res.options ?? []).filter(
          (o) =>
            o.availability !== "AVAILABILITY_STATE_UNCACHED_DOWNLOAD_REQUIRED" ||
            o.acquisitionAllowed === true,
        );
        setOptions(eligible);
      } catch {
        if (!controller.signal.aborted) {
          setError("Couldn't load available versions.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [open, client, profileId, canonicalMediaId, canonicalEpisodeId],
  );

  useEffect(() => {
    if (!open) {
      setActiveFilters(new Set());
      setStartFromBeginning(false);
      return;
    }
    void load(false);
    return () => reqRef.current?.abort();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.toLowerCase() === "r") {
        event.preventDefault();
        void load(true);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const rows = Array.from(
          listRef.current?.querySelectorAll<HTMLButtonElement>('[data-testid="stream-option-row"]') ?? [],
        );
        if (rows.length === 0) return;
        event.preventDefault();
        const idx = rows.indexOf(document.activeElement as HTMLButtonElement);
        const nextIdx =
          event.key === "ArrowDown"
            ? idx < 0
              ? 0
              : (idx + 1) % rows.length
            : idx <= 0
              ? rows.length - 1
              : idx - 1;
        rows[nextIdx]?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, load]);

  const availableChips = useMemo(() => {
    if (options.length <= 2) return [];
    return CHIPS.filter((chip) => {
      if (activeFilters.has(chip.id)) return true;
      const matches = options.filter(chip.match).length;
      return matches > 0 && matches < options.length;
    });
  }, [options, activeFilters]);

  const filtered = useMemo(() => {
    if (activeFilters.size === 0) return options;
    return options.filter((o) =>
      [...activeFilters].every((id) =>
        CHIPS.find((c) => c.id === id)?.match(o),
      ),
    );
  }, [options, activeFilters]);

  const toggleFilter = (id: FilterId) => {
    setActiveFilters((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const subtitle = [
    episode ? formatEpisodeCode(episode) : String(media.metadata?.releaseYear ?? ""),
    options.length > 0
      ? `${options.length} version${options.length === 1 ? "" : "s"}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const showSkeleton = useDelayedBusy(loading && options.length === 0);

  return (
    <Modal
      open={open}
      onClose={onClose}
      frosted
      ariaLabel={`Versions for ${primaryTitle(media)}`}
      header={
        <div className="modal-header stream-modal-header">
          <div className="stream-modal-header-inner">
            <div className="stream-modal-heading">
              <h2 className="modal-title stream-modal-title">
                {primaryTitle(media)}
              </h2>
              <p className="muted tabular stream-modal-subtitle">
                {subtitle || "\u00a0"}
              </p>
            </div>
            <div className="stream-modal-actions">
              <button
                type="button"
                className="icon-btn"
                aria-label="Refresh versions"
                disabled={loading}
                onClick={() => void load(true)}
              >
                <RefreshIcon size={16} className={loading ? "spin" : ""} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close"
                onClick={onClose}
              >
                <XIcon size={18} />
              </button>
            </div>
          </div>
        </div>
      }
    >
      {resumePositionSeconds && resumePositionSeconds > 10 && (
        <div
          className="segmented-control stream-resume-toggle"
          role="group"
          aria-label="Playback start position"
        >
          <button
            type="button"
            className={!startFromBeginning ? "active" : ""}
            aria-pressed={!startFromBeginning}
            onClick={() => setStartFromBeginning(false)}
          >
            Resume from {formatTimestamp(resumePositionSeconds)}
          </button>
          <button
            type="button"
            className={startFromBeginning ? "active" : ""}
            aria-pressed={startFromBeginning}
            onClick={() => setStartFromBeginning(true)}
          >
            From the start
          </button>
        </div>
      )}

      {availableChips.length > 0 && (
        <div className="filter-strip stream-filter-strip" style={{ marginBottom: 14 }}>
          {availableChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              className={`filter-chip filter-chip-bright${activeFilters.has(chip.id) ? " active" : ""}`}
              aria-pressed={activeFilters.has(chip.id)}
              onClick={() => toggleFilter(chip.id)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="banner banner-error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            onClick={() => void load(false)}
          >
            Retry
          </button>
        </div>
      )}

      {loading && options.length === 0 ? (
        showSkeleton ? (
          <div className="stream-list" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="stream-row stream-row-skeleton">
                <span className="stream-row-play skeleton" />
                <span className="stream-row-content">
                  <span className="skeleton skeleton-line-short" />
                  <span className="skeleton skeleton-line" />
                  <span className="skeleton skeleton-line-synopsis" />
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="stream-list-reserve" aria-hidden="true" />
        )
      ) : options.length === 0 && !error ? (
        <div className="empty-state" style={{ padding: "36px 16px" }}>
          <p>No playable streams found for this title.</p>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            onClick={() => void load(true)}
          >
            Refresh
          </button>
        </div>
      ) : filtered.length === 0 && !error ? (
        <div className="empty-state" style={{ padding: "36px 16px" }}>
          <p>No versions match your active filters.</p>
          <button
            type="button"
            className="action-pill action-pill-secondary action-pill-sm"
            onClick={() => setActiveFilters(new Set())}
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="stream-list" ref={listRef}>
          {filtered.map((option) => (
            <StreamRow
              key={option.optionId}
              option={option}
              selected={option.optionId === selectedOptionId}
              onSelect={(opt) => onSelectOption(opt, startFromBeginning)}
            />
          ))}
        </div>
      )}
    </Modal>
  );
}
