import { createCanvas, loadImage } from 'canvas';

const WIDTH = 1200;
const HEIGHT = 630;

function roundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

function fitText(ctx, value, maxWidth, startSize) {
  let size = startSize;
  do {
    ctx.font = `700 ${size}px Sans`;
    if (ctx.measureText(value).width <= maxWidth || size <= 30) break;
    size -= 3;
  } while (size > 30);
  return size;
}

export async function renderGroupGreetingCard({ kind, groupName, memberName, memberCount, avatarUrl }) {
  const isWelcome = kind === 'welcome';
  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');
  const background = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  background.addColorStop(0, '#101a35');
  background.addColorStop(0.52, isWelcome ? '#263f72' : '#542b4a');
  background.addColorStop(1, '#10121f');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const glow = ctx.createRadialGradient(940, 100, 20, 940, 100, 520);
  glow.addColorStop(0, isWelcome ? 'rgba(91,190,255,.34)' : 'rgba(255,105,150,.32)');
  glow.addColorStop(1, 'rgba(20,25,50,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  ctx.save();
  ctx.globalAlpha = 0.12;
  ctx.strokeStyle = '#d8e7ff';
  ctx.lineWidth = 2;
  for (let x = -100; x < WIDTH + 100; x += 90) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 280, HEIGHT); ctx.stroke();
  }
  ctx.restore();

  ctx.fillStyle = 'rgba(255,255,255,.08)';
  roundedRect(ctx, 58, 54, WIDTH - 116, HEIGHT - 108, 38);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.18)';
  ctx.lineWidth = 2;
  ctx.stroke();

  const accent = isWelcome ? '#78d7ff' : '#ff91b4';
  const avatarX = 310, avatarY = 315, avatarRadius = 142;
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = 34;
  ctx.beginPath(); ctx.arc(avatarX, avatarY, avatarRadius + 13, 0, Math.PI * 2);
  ctx.fillStyle = accent; ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath(); ctx.arc(avatarX, avatarY, avatarRadius, 0, Math.PI * 2); ctx.clip();
  let avatar = null;
  if (avatarUrl) {
    try {
      const response = await fetch(avatarUrl, { signal: AbortSignal.timeout(4500) });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length <= 5 * 1024 * 1024) avatar = await loadImage(bytes);
      }
    } catch {}
  }
  if (avatar) {
    const scale = Math.max((avatarRadius * 2) / avatar.width, (avatarRadius * 2) / avatar.height);
    const width = avatar.width * scale, height = avatar.height * scale;
    ctx.drawImage(avatar, avatarX - width / 2, avatarY - height / 2, width, height);
  } else {
    const fallback = ctx.createLinearGradient(avatarX - 120, avatarY - 120, avatarX + 120, avatarY + 120);
    fallback.addColorStop(0, '#6179bd'); fallback.addColorStop(1, '#252d51');
    ctx.fillStyle = fallback; ctx.fillRect(avatarX - avatarRadius, avatarY - avatarRadius, avatarRadius * 2, avatarRadius * 2);
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 118px Sans'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(memberName || '?').trim().charAt(0).toUpperCase() || '?', avatarX, avatarY + 4);
  }
  ctx.restore();

  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = accent; ctx.font = '700 30px Sans';
  ctx.fillText('SKYVERSE  /  COMMUNITY', 535, 185);
  ctx.fillStyle = '#ffffff'; ctx.font = '700 96px Sans';
  ctx.fillText(isWelcome ? 'WELCOME' : 'GOODBYE', 530, 285);

  const name = String(memberName || 'Member').slice(0, 48);
  const nameSize = fitText(ctx, name, 590, 66);
  ctx.font = `700 ${nameSize}px Sans`; ctx.fillStyle = '#ffffff';
  ctx.fillText(name, 535, 380);
  ctx.fillStyle = 'rgba(255,255,255,.78)'; ctx.font = '400 31px Sans';
  ctx.fillText(isWelcome ? 'A new chapter starts here.' : 'Thank you for being part of us.', 538, 438);
  ctx.fillStyle = 'rgba(255,255,255,.12)';
  roundedRect(ctx, 535, 475, 560, 62, 22); ctx.fill();
  ctx.fillStyle = '#ffffff'; ctx.font = '600 25px Sans';
  ctx.fillText(`${String(groupName || 'Group').slice(0, 36)}  •  ${memberCount} members`, 558, 515);
  ctx.fillStyle = 'rgba(255,255,255,.52)'; ctx.font = '500 20px Sans';
  ctx.fillText('A place to connect, share and grow.', 535, 570);
  return canvas.toBuffer('image/png');
}
