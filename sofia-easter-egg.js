(() => {
  const PIXEL_SCALE = 6;

  const EGG_TOP = [
    '.....111111.....',
    '...1111111111...',
    '..111111111111..',
    '.11111111111111.',
    '.11111222221111.',
    '1111122222221111',
    '1111223333221111',
    '1112233113322111',
    '1122331111332211',
  ];

  const EGG_BOTTOM = [
    '1122113311332211',
    '1112211133112211',
    '1111222222221111',
    '.11112222221111.',
    '.11111222221111.',
    '..111112222111..',
    '...1111222211...',
    '.....111111.....',
  ];

  const SOFIA_MASK = [
    '.....777777.....',
    '....77444477....',
    '...77445554477...',
    '...74456665447...',
    '...74456065447...',
    '...74456665447...',
    '...77444444477...',
    '....774466447...',
    '.....74466447...',
    '......446644....',
    '....8888668888..',
    '...888888888888.',
    '...88.888888.88.',
    '......88..88....',
    '.....77....77...',
    '................',
  ];

  const UFO_SPRITE = [
    '.......444444.......',
    '.....4455555544.....',
    '...44555555555544...',
    '.111111111111111111.',
    '11211211211211211211',
    '.111111111111111111.',
    '.....11......11.....',
    '....................',
  ];

  const PALETTE = {
    '1': '#e5e7eb',
    '2': '#9ca3af',
    '3': '#111827',
    '4': '#94a3b8',
    '5': '#cbd5e1',
    '6': '#1e293b',
    '7': '#78350f',
    '8': '#f8fafc',
  };

  function drawGrid(ctx, grid, startX, startY, scale = PIXEL_SCALE) {
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const ch = row[c];
        if (ch === '0' || ch === '.' || !PALETTE[ch]) continue;
        ctx.fillStyle = PALETTE[ch];
        ctx.fillRect(
          Math.round(startX + c * scale),
          Math.round(startY + r * scale),
          scale,
          scale
        );
      }
    }
  }

  function initSofiaEasterEgg() {
    if (document.getElementById('sofia-egg-stage')) return;

    const canvas = document.createElement('canvas');
    canvas.id = 'sofia-egg-stage';
    canvas.width = 260;
    canvas.height = 240;
    canvas.title = 'Натисни на пасхалку Софії!';
    canvas.style.cssText = `
      position: fixed;
      right: 18px;
      bottom: 14px;
      width: 220px;
      height: 205px;
      z-index: 9999;
      cursor: pointer;
      image-rendering: pixelated;
      pointer-events: auto;
      display: none;
    `;
    document.body.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    let state = 'egg';
    let t0 = performance.now();

    canvas.addEventListener('click', () => {
      if (state === 'egg') {
        state = 'beam_and_dance';
        t0 = performance.now();
      } else if (state === 'beam_and_dance') {
        state = 'abducted';
        t0 = performance.now();
      } else {
        state = 'egg';
        t0 = performance.now();
      }
    });

    function syncVisibility() {
      const mainEl = document.getElementById('screen-main');
      const isMainVisible = mainEl
        ? mainEl.classList.contains('active') || document.body.classList.contains('main-open')
        : true;
      canvas.style.display = isMainVisible ? 'block' : 'none';
    }

    function render(now) {
      syncVisibility();
      const elapsed = (now - t0) / 1000;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (canvas.style.display !== 'none') {
        const baseX = 80;
        const bottomEggY = 175;

        if (state === 'egg') {
          const cycle = elapsed % 2.2;
          const shakeX = cycle < 0.45 ? Math.sin(elapsed * 55) * 4 : 0;

          drawGrid(ctx, EGG_TOP, baseX + shakeX, bottomEggY - EGG_TOP.length * PIXEL_SCALE);
          drawGrid(ctx, EGG_BOTTOM, baseX + shakeX, bottomEggY);
        } else if (state === 'beam_and_dance') {
          drawGrid(ctx, EGG_BOTTOM, baseX, bottomEggY);

          const beamW = 48 + Math.sin(elapsed * 12) * 5;
          const grad = ctx.createLinearGradient(0, bottomEggY, 0, 20);
          grad.addColorStop(0, 'rgba(254, 249, 195, 0.9)');
          grad.addColorStop(0.6, 'rgba(250, 204, 21, 0.35)');
          grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
          ctx.fillStyle = grad;
          ctx.fillRect(baseX + 48 - beamW / 2, 20, beamW, bottomEggY - 20);

          const jumpOffset = Math.abs(Math.sin(elapsed * 6)) * 26;
          const danceTilt = Math.sin(elapsed * 10) * 10;
          drawGrid(ctx, SOFIA_MASK, baseX + danceTilt, bottomEggY - 78 - jumpOffset);
        } else if (state === 'abducted') {
          drawGrid(ctx, EGG_BOTTOM, baseX, bottomEggY);

          const ufoProgress = Math.min(1, elapsed / 0.8);
          const ufoX = baseX - 12;
          const ufoY = -30 + ufoProgress * 56 + Math.sin(elapsed * 5) * 3;

          if (ufoProgress >= 0.65) {
            const greenGrad = ctx.createLinearGradient(0, ufoY + 38, 0, bottomEggY);
            greenGrad.addColorStop(0, 'rgba(74, 222, 128, 0.72)');
            greenGrad.addColorStop(1, 'rgba(34, 197, 94, 0.08)');
            ctx.fillStyle = greenGrad;
            ctx.beginPath();
            ctx.moveTo(ufoX + 35, ufoY + 38);
            ctx.lineTo(ufoX + 85, ufoY + 38);
            ctx.lineTo(ufoX + 115, bottomEggY);
            ctx.lineTo(ufoX + 5, bottomEggY);
            ctx.closePath();
            ctx.fill();

            const lift = Math.min(1, (elapsed - 0.5) / 1.4);
            const sofiaY = (bottomEggY - 78) * (1 - lift) + (ufoY + 36) * lift;
            const scaleFactor = Math.max(0.25, 1 - lift * 0.65);
            drawGrid(
              ctx,
              SOFIA_MASK,
              baseX + Math.sin(elapsed * 14) * 8 + lift * 24,
              sofiaY,
              Math.max(2, Math.round(PIXEL_SCALE * scaleFactor))
            );
          }

          drawGrid(ctx, UFO_SPRITE, ufoX, ufoY);
        }
      }

      requestAnimationFrame(render);
    }

    requestAnimationFrame(render);
    console.log('[Sofia Easter Egg] Ініціалізовано');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSofiaEasterEgg);
  } else {
    initSofiaEasterEgg();
  }
})();
