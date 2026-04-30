import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type TrackSliderProps = {
  min?: number;
  max?: number;
  value?: number;
  onChange?: (v: number) => void;
  stops: number[];
  stopLabels: Record<number, string>;
  snapThreshold?: number; // value-units
  velocityThreshold?: number; // px/ms
  defaultValue?: number;
  zoom?: number;  // Higher zoom = more pixels per value-unit,
  onZoomChange?: (z: number) => void;
  zoomMin?: number;
  zoomMax?: number;
  zoomStep?: number;
  showZoomControls?: boolean;
  unit?: string;
};

export default function TrackSlider({
  min = 0,
  max = 100,
  value,
  onChange,
  stops,
  stopLabels,
  snapThreshold = 3,
  velocityThreshold = 0.5,
  defaultValue,
  zoom = 1,
  onZoomChange,
  zoomMin = 1,
  zoomMax = 10,
  zoomStep = 0.1,
  showZoomControls = true,
  unit = "",
}: TrackSliderProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const range = Math.max(1e-9, max - min);
  const clampValue = useCallback(
    (v: number) => Math.min(max, Math.max(min, v)),
    [max, min],
  );
  const clampZoom = useCallback((z: number) => Math.min(zoomMax, Math.max(zoomMin, z)), [zoomMax, zoomMin]);

  const sortedStops = useMemo(() => {
    const dedup = Array.from(new Set(stops.map((s) => clampValue(s))));
    dedup.sort((a, b) => a - b);
    return dedup;
  }, [stops, clampValue]);

  const [internalValue, setInternalValue] = useState(() =>
    clampValue(defaultValue ?? min),
  );
  const isControlled = value !== undefined;
  const currentValue = isControlled ? clampValue(value) : internalValue;

  const [containerWidth, setContainerWidth] = useState(0);

  const [internalZoom, setInternalZoom] = useState(() =>
    clampZoom(zoom ?? 1),
  );
  const isZoomControlled = zoom !== undefined;
  const currentZoom = isZoomControlled ? clampZoom(zoom) : internalZoom;

  const setZoom = (nextZoom: number) => {
    const z = clampZoom(nextZoom);
    if (!isZoomControlled) setInternalZoom(z);
    onZoomChange?.(z);
  };

  // Track length (px). This is the "scrollable" visual track beneath the fixed center indicator.
  const pxPerUnit = 8 * currentZoom; // tuned for touch feel; keeps DOM light (no per-unit ticks)
  const trackLengthPx = Math.max(240, range * pxPerUnit);

  const offsetRef = useRef(0); // translateX(px) applied to the track
  const isDraggingRef = useRef(false);

  // Pointer + velocity tracking (smoothed)
  const startXRef = useRef(0);
  const startOffsetRef = useRef(0);
  const lastXRef = useRef(0);
  const lastTRef = useRef(0);
  const velocitySmoothedRef = useRef(0); // px/ms (signed)

  const rafRef = useRef<number | null>(null);

  const getCenterPx = useCallback(() => containerWidth / 2, [containerWidth]);

  const valueToOffsetPx = useCallback(
    (v: number) => {
      const center = getCenterPx();
      const posOnTrack = ((v - min) / range) * trackLengthPx; // 0..trackLengthPx
      return center - posOnTrack;
    },
    [min, range, trackLengthPx, getCenterPx],
  );

  const offsetPxToValue = useCallback(
    (offsetPx: number) => {
      const center = getCenterPx();
      const posOnTrack = center - offsetPx; // 0..trackLengthPx
      const ratio = posOnTrack / trackLengthPx;
      return clampValue(min + ratio * range);
    },
    [min, range, trackLengthPx, getCenterPx, clampValue],
  );

  const clampOffsetPx = useCallback(
    (offsetPx: number) => {
      const center = getCenterPx();
      // When value = min => offset = center
      // When value = max => offset = center - trackLengthPx
      return Math.min(center, Math.max(center - trackLengthPx, offsetPx));
    },
    [trackLengthPx, getCenterPx],
  );

  const setValueAndOffset = useCallback(
    (nextValue: number) => {
      const v = clampValue(nextValue);
      offsetRef.current = clampOffsetPx(valueToOffsetPx(v));
      if (!isControlled) setInternalValue(v);
      onChange?.(v);
    },
    [clampOffsetPx, valueToOffsetPx, isControlled, onChange, clampValue],
  );

  const findClosestStop = useCallback((v: number) => {
    if (sortedStops.length === 0) return null;
    let best = sortedStops[0];
    let bestDist = Math.abs(v - best);
    for (let i = 1; i < sortedStops.length; i++) {
      const s = sortedStops[i]!;
      const d = Math.abs(v - s);
      if (d < bestDist) {
        best = s;
        bestDist = d;
      }
    }
    return { stop: best, dist: bestDist };
  }, [sortedStops]);

  const applyMagnet = (v: number, velocityAbs: number) => {
    const closest = findClosestStop(v);
    if (!closest) return v;
    if (velocityAbs >= velocityThreshold) return v;
    if (closest.dist > snapThreshold) return v;

    // Gentle pull towards the stop (avoids jittery hard snaps during drag).
    const t = 1 - closest.dist / Math.max(1e-9, snapThreshold); // 0..1
    const strength = 0.85;
    return v + (closest.stop - v) * (t * strength);
  };

  const stopRaf = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const animateToOffset = (targetOffset: number, durationMs: number) => {
    stopRaf();
    const startOffset = offsetRef.current;
    const startT = performance.now();
    const target = clampOffsetPx(targetOffset);

    const tick = () => {
      const now = performance.now();
      const t = Math.min(1, (now - startT) / Math.max(1, durationMs));
      const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
      const nextOffset = startOffset + (target - startOffset) * eased;
      offsetRef.current = clampOffsetPx(nextOffset);

      // Keep value in sync (even in controlled mode we still emit onChange).
      const nextValue = offsetPxToValue(offsetRef.current);
      if (!isControlled) setInternalValue(nextValue);
      onChange?.(nextValue);

      // force rerender
      setFrame((x) => x + 1);

      if (t < 1) rafRef.current = requestAnimationFrame(tick);
      else rafRef.current = null;
    };

    rafRef.current = requestAnimationFrame(tick);
  };

  const [frame, setFrame] = useState(0); // render trigger for offsetRef changes
  void frame;

  const updateFromClientX = (clientX: number) => {
    if (!isDraggingRef.current) return;
    if (!containerWidth) return;

    const now = performance.now();
    const dx = clientX - lastXRef.current;
    const dt = Math.max(1, now - lastTRef.current);

    lastXRef.current = clientX;
    lastTRef.current = now;

    // Signed velocity in px/ms, EMA-smoothed
    const instV = dx / dt;
    const alpha = 0.25;
    velocitySmoothedRef.current =
      alpha * instV + (1 - alpha) * velocitySmoothedRef.current;

    const nextOffset = clampOffsetPx(
      startOffsetRef.current + (clientX - startXRef.current),
    );
    offsetRef.current = nextOffset;

    const rawValue = offsetPxToValue(offsetRef.current);
    const nextValue = applyMagnet(
      rawValue,
      Math.abs(velocitySmoothedRef.current),
    );

    // If magnet adjusted value, recompute offset to keep indicator aligned.
    const snappedOffset = clampOffsetPx(valueToOffsetPx(nextValue));
    offsetRef.current = snappedOffset;

    if (!isControlled) setInternalValue(nextValue);
    onChange?.(nextValue);
    setFrame((x) => x + 1);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!containerWidth) return;
    (e.currentTarget as HTMLDivElement).setPointerCapture?.(e.pointerId);
    stopRaf();

    isDraggingRef.current = true;

    // Ensure offset matches current value at drag start (prevents drift in controlled mode).
    offsetRef.current = clampOffsetPx(valueToOffsetPx(currentValue));

    startXRef.current = e.clientX;
    startOffsetRef.current = offsetRef.current;
    lastXRef.current = e.clientX;
    lastTRef.current = performance.now();
    velocitySmoothedRef.current = 0;

    setFrame((x) => x + 1);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!isDraggingRef.current) return;
    updateFromClientX(e.clientX);
  };

  const onPointerUp = () => {
    if (!containerWidth) return;
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;

    const velocityAbs = Math.abs(velocitySmoothedRef.current);
    const rawValue = offsetPxToValue(offsetRef.current);

    const closest = findClosestStop(rawValue);

    // Slow: snap to closest stop if within threshold (on release).
    if (
      closest &&
      velocityAbs < velocityThreshold &&
      closest.dist <= snapThreshold
    ) {
      animateToOffset(valueToOffsetPx(closest.stop), 160);
      return;
    }

    // Fast: optional inertia (small continuation), then optionally snap if it slows and is near a stop.
    if (velocityAbs >= velocityThreshold) {
      const v0 = velocitySmoothedRef.current; // signed
      const friction = 0.0045; // px/ms^2-ish (tuned)
      const start = performance.now();
      const startOffset = offsetRef.current;

      stopRaf();
      const inertialTick = () => {
        const now = performance.now();
        const t = now - start; // ms
        const sign = Math.sign(v0) || 1;
        const v = Math.max(0, Math.abs(v0) - friction * t) * sign;
        const dx = v * 16; // approximate per-frame; stable enough for feel
        const nextOffset = clampOffsetPx(offsetRef.current + dx);
        offsetRef.current = nextOffset;

        const nextValue = offsetPxToValue(offsetRef.current);
        if (!isControlled) setInternalValue(nextValue);
        onChange?.(nextValue);
        setFrame((x) => x + 1);

        const done =
          Math.abs(v) <= 0.02 || nextOffset === clampOffsetPx(nextOffset);
        if (!done) {
          rafRef.current = requestAnimationFrame(inertialTick);
          return;
        }

        rafRef.current = null;

        // After inertia ends, do a final snap if it’s close enough.
        const endValue = offsetPxToValue(offsetRef.current);
        const endClosest = findClosestStop(endValue);
        if (endClosest && endClosest.dist <= snapThreshold) {
          animateToOffset(valueToOffsetPx(endClosest.stop), 140);
        }
      };

      rafRef.current = requestAnimationFrame(inertialTick);
      void startOffset;
      return;
    }

    // Otherwise (no snap), just clamp + sync value.
    setValueAndOffset(rawValue);
  };

  // Measure container width and keep offset synced to current value when not dragging.
  useEffect(() => {
    if (!containerRef.current) return;

    const el = containerRef.current;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      setContainerWidth(w);
    });

    ro.observe(el);
    setContainerWidth(el.getBoundingClientRect().width);

    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!containerWidth) return;
    if (isDraggingRef.current) return;
    offsetRef.current = clampOffsetPx(valueToOffsetPx(currentValue));
    setFrame((x) => x + 1);
  }, [
    clampOffsetPx,
    containerWidth,
    currentValue,
    trackLengthPx,
    valueToOffsetPx,
  ]);

  useEffect(() => stopRaf, []);

  const offsetPx = offsetRef.current;

  // Visual ticks
  const bigTickPositions = useMemo(() => {
    return sortedStops.map((s) => ({
      value: s,
      x: ((s - min) / range) * trackLengthPx,
    }));
  }, [sortedStops, min, range, trackLengthPx]);

  const activeStopLabel = useMemo(() => {
    const closest = findClosestStop(currentValue);
    if (!closest) return null;

    // "Reached" should mean we’re essentially at the stop after snapping/animating.
    // Use a small value-space tolerance so float math doesn’t prevent labels.
    const reachedEpsilon = Math.min(0.01, snapThreshold * 0.1);
    if (closest.dist > reachedEpsilon) return null;

    return stopLabels[closest.stop] ?? String(closest.stop);
  }, [findClosestStop, currentValue, snapThreshold, stopLabels]);

  return (
    <div className="track-slider">
      <div className="track-slider__value">{currentValue.toFixed(2)} {unit}</div>
      {/* {showZoomControls ? (
          <div className="absolute left-0 top-full z-30 flex items-center gap-1">
            <button
              type="button"
              className="h-7 w-7 rounded bg-white/95 text-sm font-semibold text-blue shadow-sm ring-1 ring-blue/20 disabled:opacity-40"
              onClick={(e) => {
                e.stopPropagation();
                setZoom(currentZoom - zoomStep);
              }}
              disabled={currentZoom <= zoomMin + 1e-9}
              aria-label="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              className="h-7 w-7 rounded bg-white/95 text-sm font-semibold text-blue shadow-sm ring-1 ring-blue/20 disabled:opacity-40"
              onClick={(e) => {
                e.stopPropagation();
                setZoom(currentZoom + zoomStep);
              }}
              disabled={currentZoom >= zoomMax - 1e-9}
              aria-label="Zoom in"
            >
              +
            </button>
          </div>
        ) : null} */}
      <div
        ref={containerRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="track-slider__container"
      >
        {activeStopLabel ? (
          <div className="track-slider__activeLabelWrap">
            <div className="track-slider__activeLabelPill">
              {activeStopLabel}
            </div>
          </div>
        ) : null}
        <div className="track-slider__overflowhide__container relatiive">
          <div className="track-slider__vignette track-slider__vignette--left" />
          <div className="track-slider__vignette track-slider__vignette--right" />

          <div className="track-slider__indicator" />

          <div
            className="track-slider__track"
            style={{
              width: `${trackLengthPx}px`,
              transform: `translateX(${offsetPx}px) translateY(-50%)`,
              willChange: "transform",
            }}
          >
            <div
              className="track-slider__ticks"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(to right, rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px, transparent 1px, transparent 12px)",
                borderRadius: 8,
              }}
            >
              {bigTickPositions.map((p) => (
                <div
                  key={p.value}
                  className="track-slider__tick"
                  style={{ left: `${p.x}px`, transform: "translateX(-50%)" }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
