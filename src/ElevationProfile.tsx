import type { ProfilePoint } from "./geo";
import {
  clamp01,
  elevationColorCssRgb,
  elevationColorCssRgba,
  elevationRampMax,
} from "./geo";

function nicePadding(min: number, max: number) {
  const span = Math.max(1e-6, max - min);
  const pad = span * 0.08;
  return { min: min - pad, max: max + pad };
}

export type WaypointMarker = {
  name: string;
  dM: number;
  timestamp: string | null;
};

export type ElevationProfileProps = {
  profile: ProfilePoint[];
  minEle: number;
  maxEle: number;
  totalDistM: number;
  hoverDM: number | null;
  onHoverDistance?: (dM: number | null) => void;
  waypointMarkers?: WaypointMarker[];
};

type Segment = {
  key: number;
  fillD: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  midEle: number;
};

export function ElevationProfile(props: ElevationProfileProps) {
  const { profile, minEle, maxEle, totalDistM, onHoverDistance, hoverDM, waypointMarkers } = props;
  const width = 1000;
  const height = 140;
  const pad = { l: 12, r: 12, t: 10, b: 16 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const yRange = nicePadding(minEle, maxEle);
  const rampMax = elevationRampMax(minEle, maxEle);
  const baseY = pad.t + plotH;

  const xFor = (dM: number) => pad.l + (dM / Math.max(1e-6, totalDistM)) * plotW;
  const yFor = (eleM: number) =>
    pad.t + (1 - (eleM - yRange.min) / Math.max(1e-6, yRange.max - yRange.min)) * plotH;

  const segments: Segment[] = [];
  for (let i = 0; i < profile.length - 1; i++) {
    const p0 = profile[i];
    const p1 = profile[i + 1];
    const x0 = xFor(p0.dM);
    const y0 = yFor(p0.eleM);
    const x1 = xFor(p1.dM);
    const y1 = yFor(p1.eleM);
    const midEle = (p0.eleM + p1.eleM) / 2;
    const fillD = `M ${x0.toFixed(2)} ${y0.toFixed(2)} L ${x1.toFixed(2)} ${y1.toFixed(2)} L ${x1.toFixed(2)} ${baseY.toFixed(2)} L ${x0.toFixed(2)} ${baseY.toFixed(2)} Z`;
    segments.push({ key: i, fillD, x0, y0, x1, y1, midEle });
  }

  const hoverX = hoverDM == null ? null : xFor(hoverDM);
  const hoverIdx =
    hoverDM == null
      ? -1
      : Math.max(
          0,
          Math.min(
            profile.length - 1,
            profile.findIndex((p) => p.dM >= hoverDM),
          ),
        );
  const hoverP = hoverIdx >= 0 ? profile[hoverIdx] : null;

  return (
    <svg
      className="route3d__profileSvg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      onMouseMove={(e) => {
        if (!onHoverDistance) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = (e.clientX - rect.left) / Math.max(1, rect.width);
        onHoverDistance(clamp01(x) * totalDistM);
      }}
      onMouseLeave={() => onHoverDistance?.(null)}
      role="img"
      aria-label="Elevation profile"
    >
      <rect x="0" y="0" width={width} height={height} rx="10" ry="10" fill="rgba(255,255,255,0.03)" />

      {segments.map((s) => (
        <path
          key={`fill-${s.key}`}
          d={s.fillD}
          fill={elevationColorCssRgba(s.midEle, minEle, rampMax, 0.22)}
        />
      ))}

      {segments.map((s) => (
        <line
          key={`line-${s.key}`}
          x1={s.x0}
          y1={s.y0}
          x2={s.x1}
          y2={s.y1}
          stroke={elevationColorCssRgb(s.midEle, minEle, rampMax)}
          strokeWidth={3}
          strokeLinecap="round"
        />
      ))}

      <g opacity="0.6">
        {[0.25, 0.5, 0.75].map((t) => {
          const y = pad.t + t * plotH;
          return (
            <line key={t} x1={pad.l} y1={y} x2={pad.l + plotW} y2={y} stroke="rgba(255,255,255,0.10)" />
          );
        })}
      </g>

      {waypointMarkers?.map((m, i) => {
        const wx = xFor(m.dM);
        return (
          <g key={`wm-${i}`}>
            <line
              x1={wx}
              y1={pad.t}
              x2={wx}
              y2={baseY}
              stroke="rgba(255,255,255,0.15)"
              strokeWidth="1"
              strokeDasharray="3,3"
            />
            <circle
              cx={wx}
              cy={baseY}
              r="2.5"
              fill="rgba(255,255,255,0.55)"
            />
            <text
              x={wx}
              y={pad.t - 2}
              fill="rgba(255,255,255,0.45)"
              fontSize="7"
              textAnchor="middle"
            >
              {m.timestamp ?? m.name}
            </text>
          </g>
        );
      })}

      {hoverX != null && hoverP ? (
        <g>
          <line x1={hoverX} y1={pad.t} x2={hoverX} y2={pad.t + plotH} stroke="rgba(255,255,255,0.35)" />
          <circle
            cx={hoverX}
            cy={yFor(hoverP.eleM)}
            r="5"
            fill={elevationColorCssRgb(hoverP.eleM, minEle, rampMax)}
            stroke="rgba(11,11,14,0.85)"
            strokeWidth="1.5"
          />
        </g>
      ) : null}
    </svg>
  );
}

export function ElevationProfilePlaceholder() {
  return (
    <svg className="route3d__profileSvg" viewBox="0 0 1000 140" preserveAspectRatio="none" aria-hidden="true">
      <rect x="0" y="0" width="1000" height="140" rx="10" ry="10" fill="rgba(255,255,255,0.03)" />
      <path
        d="M 20 90 C 180 35 260 115 420 72 C 560 32 700 120 820 70 C 900 40 950 75 980 60"
        fill="none"
        stroke="rgba(255,255,255,0.18)"
        strokeWidth="2.5"
      />
    </svg>
  );
}
