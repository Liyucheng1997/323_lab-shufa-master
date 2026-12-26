/** 画一支毛笔（光标用）。笔尖在原点，笔杆向右上。 */
export function drawBrush(x, X, Y, u, { press = 0.5, lift = 0, dir = 0, alpha = 1, wet = 1 }) {
  const L = u * 1.0;
  x.save();
  x.globalAlpha = alpha;
  // 影子：提得越高离得越远越淡
  x.save();
  x.translate(X + lift * u * 0.22, Y + lift * u * 0.16);
  x.rotate(0.95); x.scale(1, 0.32);
  x.fillStyle = `rgba(20,14,8,${0.16 * (1 - lift * 0.55)})`;
  x.filter = `blur(${Math.max(1, u * (0.03 + lift * 0.05))}px)`;
  x.beginPath(); x.ellipse(0, -L * 0.62, L * 0.09, L * 0.7, 0, 0, 7); x.fill();
  x.restore();
  x.translate(X, Y - lift * u * 0.26);
  x.rotate(0.42 + dir * 0.10);
  const bend = press * (1 - lift), w = L * (0.075 + bend * 0.03), h = L * (0.40 - bend * 0.07);
  // 笔毫
  const g = x.createLinearGradient(0, 0, 0, -h);
  g.addColorStop(0, '#120f0e'); g.addColorStop(0.55 + 0.25 * wet, '#2a2421'); g.addColorStop(1, '#a58f70');
  x.fillStyle = g;
  x.beginPath(); x.moveTo(-dir * w * 0.8 * bend, 0);
  x.bezierCurveTo(w * 0.5, -h * 0.12, w * 1.25, -h * 0.45, w * 0.78, -h);
  x.lineTo(-w * 0.78, -h);
  x.bezierCurveTo(-w * 1.25, -h * 0.45, -w * 0.5, -h * 0.12, -dir * w * 0.8 * bend, 0); x.fill();
  // 笔斗
  x.fillStyle = '#3a1712'; x.beginPath(); x.moveTo(-w * 0.84, -h + 1); x.lineTo(w * 0.84, -h + 1); x.lineTo(w * 0.66, -h - L * 0.12); x.lineTo(-w * 0.66, -h - L * 0.12); x.fill();
  // 竹杆
  const b = x.createLinearGradient(-w * 0.6, 0, w * 0.6, 0);
  b.addColorStop(0, '#7f5a30'); b.addColorStop(0.35, '#d9b679'); b.addColorStop(1, '#6f4c27');
  x.fillStyle = b; x.fillRect(-w * 0.55, -h - L * 1.35, w * 1.1, L * 1.24);
  x.fillStyle = 'rgba(70,40,15,.55)';
  x.fillRect(-w * 0.6, -h - L * 0.55, w * 1.2, Math.max(1, L * 0.012)); x.fillRect(-w * 0.6, -h - L * 1.0, w * 1.2, Math.max(1, L * 0.012));
  x.restore();
}
