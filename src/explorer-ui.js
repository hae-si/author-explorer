// Layout calculations adapted from Yume 2kki Explorer (MIT), src/app.js.
export function drawExplorerCaption(ctx, name, x, y, width, size, color) {
  ctx.font = size + 'px "MS Gothic", Consolas, monospace';
  ctx.fillStyle = color;
  ctx.strokeStyle = '#110b1d';
  ctx.lineWidth = size * 0.19;
  ctx.lineJoin = 'round';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const words = name.split(/\s+/);
  const lines = [];
  for (const word of words) {
    const previous = lines.at(-1);
    const merged = previous ? previous + ' ' + word : word;
    if (previous && ctx.measureText(merged).width <= width) lines[lines.length - 1] = merged;
    else lines.push(word);
  }
  for (const [index, line] of lines.entries()) {
    const baseline = y + (index - (lines.length - 1) / 2) * size;
    ctx.strokeText(line, x, baseline, width);
    ctx.fillText(line, x, baseline, width);
  }
}
