/** Pressure drop at each sensor through the replayed day, against the alarm threshold. */
export default function Hours({ series, threshold, hour, onHour }: {
  series: { id: string; drop: number[] }[]; threshold: number; hour: number; onHour(h: number): void;
}) {
  const W = 640, H = 190, L = 44, R = 60, T = 12, B = 26;
  const last = (series[0]?.drop.length ?? 25) - 1;
  const top = Math.max(threshold * 1.2, ...series.map((s) => Math.max(...s.drop) * 1.1));
  const x = (h: number) => L + (h / last) * (W - L - R), y = (v: number) => T + (1 - Math.max(v, 0) / top) * (H - T - B);
  // Keep the line labels from sitting on top of each other
  const labels = series.map((s) => ({ id: s.id, y: y(s.drop[hour]) })).sort((a, b) => a.y - b.y);
  labels.forEach((l, i) => { if (i) l.y = Math.max(l.y, labels[i - 1].y + 13); });
  const over = labels.length ? labels[labels.length - 1].y - (H - B + 4) : 0;
  if (over > 0) labels.forEach((l) => (l.y -= over));
  return (
    <figure className="hours">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Pressure drop at each sensor by hour">
        {[0, 6, 12, 18, 24].filter((h) => h <= last).map((h) => <text key={h} x={x(h)} y={H - 6} className="tick" textAnchor="middle">{h}:00</text>)}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="axis" />
        <text x={L - 6} y={y(0) + 4} className="tick" textAnchor="end">0 m</text>
        <line x1={L} x2={W - R} y1={y(threshold)} y2={y(threshold)} className="limit" />
        <text x={L - 6} y={y(threshold) + 4} className="tick limit-text" textAnchor="end">{threshold.toFixed(2)}</text>
        {series.map((s) => (
          <polyline key={s.id} className={Math.max(...s.drop.slice(0, hour + 1)) >= threshold ? "over" : ""}
            points={s.drop.slice(0, hour + 1).map((v, h) => `${x(h)},${y(v)}`).join(" ")} />
        ))}
        {labels.map((l) => <text key={l.id} x={x(hour) + 6} y={l.y + 4} className="line-label">{l.id}</text>)}
        <line x1={x(hour)} x2={x(hour)} y1={T} y2={H - B} className="now" />
      </svg>
      <label className="scrub">Hour {hour}:00
        <input type="range" min={0} max={last} value={hour} onChange={(e) => onHour(+e.target.value)} />
      </label>
    </figure>
  );
}
