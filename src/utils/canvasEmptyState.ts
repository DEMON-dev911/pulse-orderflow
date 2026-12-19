export function drawCanvasEmptyState(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  pixelRatio: number,
  message: string,
) {
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.fillStyle = '#070A10';
  context.fillRect(0, 0, width, height);

  context.strokeStyle = 'rgba(22, 31, 48, 0.72)';
  context.lineWidth = 1;
  for (let index = 1; index <= 4; index += 1) {
    const y = Math.round((height * index) / 5) + 0.5;
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(width, y);
    context.stroke();
  }
  for (let index = 1; index <= 6; index += 1) {
    const x = Math.round((width * index) / 7) + 0.5;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, height);
    context.stroke();
  }

  context.font = '12px Inter, sans-serif';
  context.fillStyle = '#94A3B8';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  const maxWidth = Math.max(100, width - 32);
  const words = message.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);

  const lineHeight = 18;
  const startY = height / 2 - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((text, index) => {
    context.fillText(text, width / 2, startY + index * lineHeight, maxWidth);
  });
}
