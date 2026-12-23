(function () {
  window.Emberfall = window.Emberfall || {};

  const TILE = 50;

  function hash2(x, y) {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  }

  class TacticalRenderer {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cb = callbacks || {};

      this.camX = 0;
      this.camY = 0;
      this.zoom = 1;
      this.hoverTile = null;
      this.isDragging = false;
      this.dragMoved = false;
      this.dragStart = { x: 0, y: 0 };
      this.camStart = { x: 0, y: 0 };

      this.visualPos = {};
      this.floats = [];
      this.particles = [];
      this.beams = [];
      this.rings = [];
      this.shake = 0;

      this.overlays = {
        mode: 'move',
        reachable: {},
        pathPreview: [],
        pathCost: 0,
        targetTiles: {},
        aoeRadius: 0,
        aoeColor: '#fb923c',
        aoeValidTiles: null,
      };

      this.rafId = null;
      this.lastTime = 0;
      this.bindEvents();
      this.viewW = 0;
      this.viewH = 0;
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.resize();
      window.addEventListener('resize', () => this.resize());
      if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
        window.visualViewport.addEventListener('resize', () => this.resize());
        window.visualViewport.addEventListener('scroll', () => this.resize());
      }
      if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
        this._ro = new ResizeObserver(() => this.resize());
        this._ro.observe(this.canvas.parentElement);
      }
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return; // Hidden screen — wait until visible!
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const prevW = this.viewW || 0;
      const prevH = this.viewH || 0;
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (this.canvas.width !== targetW) this.canvas.width = targetW;
      if (this.canvas.height !== targetH) this.canvas.height = targetH;
      this.dpr = dpr;
      this.viewW = rect.width;
      this.viewH = rect.height;
      // Keep vertical board position locked so hiding "Roll 2d6 Move" never shifts tiles down under your finger
      if (this._didFit && prevW > 10 && Math.abs(rect.width - prevW) > 1) {
        this.camX += (rect.width - prevW) / 2;
      }
      this.fitBoardIfNeeded();
    }

    fitBoardIfNeeded(force = false) {
      const state = window.Emberfall.STATE.getState();
      if (!state.floor) return;
      const bw = state.floor.width * TILE;
      const bh = state.floor.height * TILE;
      if (force || !this._didFit) {
        if (!force && this.viewW <= 700) {
          // On phones, start zoomed in to fingertip-sized tiles (~42px) centered on the active hero
          this.zoom = 0.85;
          const active = window.Emberfall.STATE.getActiveUnit();
          if (active && active.x !== undefined && active.y !== undefined) {
            this.centerOnTile(active.x, active.y);
          } else {
            this.camX = (this.viewW - bw * this.zoom) / 2;
            this.camY = (this.viewH - bh * this.zoom) / 2;
          }
        } else {
          const fitX = (this.viewW - 16) / bw;
          const fitY = (this.viewH - 16) / bh;
          this.zoom = Math.max(0.28, Math.min(1.2, Math.min(fitX, fitY)));
          this.camX = (this.viewW - bw * this.zoom) / 2;
          this.camY = (this.viewH - bh * this.zoom) / 2;
        }
        this._didFit = true;
      }
    }

    centerOnTile(tx, ty) {
      const wx = (tx + 0.5) * TILE * this.zoom;
      const wy = (ty + 0.5) * TILE * this.zoom;
      this.camX = this.viewW / 2 - wx;
      this.camY = this.viewH / 2 - wy;
    }

    zoomBy(factor) {
      const cx = this.viewW / 2;
      const cy = this.viewH / 2;
      const nextZoom = Math.max(0.28, Math.min(2.2, this.zoom * factor));
      const wx = (cx - this.camX) / this.zoom;
      const wy = (cy - this.camY) / this.zoom;
      this.zoom = nextZoom;
      this.camX = cx - wx * this.zoom;
      this.camY = cy - wy * this.zoom;
    }

    screenToWorld(clientX, clientY, viewOverride = null) {
      const rect = this.canvas.getBoundingClientRect();
      const v = viewOverride || this._lastView;
      const rw = v ? (v.width || rect.width) : rect.width;
      const rh = v ? (v.height || rect.height) : rect.height;
      const rl = v ? v.left : rect.left;
      const rt = v ? v.top : rect.top;
      const camX = v ? v.camX : this.camX;
      const camY = v ? v.camY : this.camY;
      const zoom = v ? v.zoom : this.zoom;
      const sx = (clientX - rl) * (rw > 0 ? (this.viewW / rw) : 1);
      const sy = (clientY - rt) * (rh > 0 ? (this.viewH / rh) : 1);
      return {
        wx: (sx - camX) / zoom,
        wy: (sy - camY) / zoom,
        zoom,
      };
    }

    screenToTile(clientX, clientY, viewOverride = null) {
      const { wx, wy, zoom } = this.screenToWorld(clientX, clientY, viewOverride);
      return { x: Math.floor(wx / TILE), y: Math.floor(wy / TILE), wx, wy, zoom };
    }

    findUnitAtWorld(wx, wy, minScreenPx = 18, filterFn = null) {
      const zoom = this._lastView ? this._lastView.zoom : this.zoom;
      const tilePx = TILE * Math.max(0.25, zoom);
      const units = window.Emberfall.STATE.getAllUnits();
      const tappedX = Math.floor(wx / TILE);
      const tappedY = Math.floor(wy / TILE);
      // Always prefer a unit standing on the exact tapped tile first
      for (const u of units) {
        if (!window.Emberfall.ENGINE.isAlive(u)) continue;
        if (filterFn && !filterFn(u)) continue;
        if (u.x === tappedX && u.y === tappedY) return u;
      }
      // Cap fallback snap radius relative to actual tile size so zoomed-out mobile taps never grab a neighbor 2 tiles away
      const cappedPx = Math.min(minScreenPx, tilePx * 0.68);
      let best = null;
      let bestDist = Infinity;
      for (const u of units) {
        if (!window.Emberfall.ENGINE.isAlive(u)) continue;
        if (filterFn && !filterFn(u)) continue;
        const vp = this.visualPos[u.uid] || { x: u.x, y: u.y };
        const cx = (vp.x + 0.5) * TILE;
        const cy = (vp.y + 0.5) * TILE;
        const baseR = u.isBoss ? 22 : (u.tier === 'purple' ? 19 : 16);
        const hitRadius = Math.max(baseR, cappedPx / Math.max(0.25, zoom));
        const d = Math.hypot(wx - cx, wy - cy);
        if (d <= hitRadius && d < bestDist) {
          bestDist = d;
          best = u;
        }
      }
      return best;
    }

    bindEvents() {
      this.activePointers = new Map();
      this.downPointerId = null;
      this.pinchDist = null;

      const clearPointers = () => {
        this.activePointers.clear();
        this.downPointerId = null;
        this.pinchDist = null;
        this.isDragging = false;
        this.dragMoved = false;
        this._lastPointerTs = 0;
      };
      this.resetInput = clearPointers;
      window.addEventListener('blur', clearPointers);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) clearPointers();
      });

      this.canvas.addEventListener('touchend', (e) => {
        // Kill delayed synthetic click events on iOS/Android so a newly-opened modal can never flash-close
        if (e.cancelable) e.preventDefault();
      }, { passive: false });

      this.canvas.addEventListener('pointerdown', (e) => {
        const mr = document.getElementById('modal-root');
        if (mr && !mr.classList.contains('hidden')) return;
        const do_ = document.getElementById('duel-overlay');
        if (do_ && !do_.classList.contains('hidden')) return;
        const now = performance.now();
        // Recover cleanly if a previous pointer never delivered pointerup/pointercancel (e.g. after a modal, duel, or pinch)
        if (e.isPrimary && this.activePointers.size > 0 && (!this.isDragging || (this._lastPointerTs && now - this._lastPointerTs > 1200))) {
          clearPointers();
        }
        this._lastPointerTs = now;
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.activePointers.size === 2) {
          const pts = Array.from(this.activePointers.values());
          this.pinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          this.dragMoved = true;
          this.downPointerId = null;
          return;
        }
        if (this.activePointers.size === 1) {
          this.downPointerId = e.pointerId;
          this.isDragging = true;
          this.dragMoved = false;
          this.dragStart = { x: e.clientX, y: e.clientY };
          this.dragStartView = this._lastView ? { ...this._lastView } : null;
          this.camStart = { x: this.camX, y: this.camY };
        }
      });

      window.addEventListener('pointermove', (e) => {
        this._lastPointerTs = performance.now();
        if (this.activePointers.has(e.pointerId)) {
          this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }
        if (this.activePointers.size === 2) {
          const pts = Array.from(this.activePointers.values());
          const d = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          if (this.pinchDist && d > 0) {
            const rect = this.canvas.getBoundingClientRect();
            const mx = (pts[0].x + pts[1].x) / 2 - rect.left;
            const my = (pts[0].y + pts[1].y) / 2 - rect.top;
            const nextZoom = Math.max(0.28, Math.min(2.2, this.zoom * (d / this.pinchDist)));
            const wx = (mx - this.camX) / this.zoom;
            const wy = (my - this.camY) / this.zoom;
            this.zoom = nextZoom;
            this.camX = mx - wx * this.zoom;
            this.camY = my - wy * this.zoom;
          }
          this.pinchDist = d;
          this.dragMoved = true;
          return;
        }
        if (this.isDragging && e.pointerId === this.downPointerId) {
          const dx = e.clientX - this.dragStart.x;
          const dy = e.clientY - this.dragStart.y;
          const dragThreshold = (e.pointerType === 'touch' || e.pointerType === 'pen') ? 10 : 6;
          if (Math.hypot(dx, dy) > dragThreshold) {
            this.dragMoved = true;
            this.camX = this.camStart.x + dx;
            this.camY = this.camStart.y + dy;
          }
        }
        const rect = this.canvas.getBoundingClientRect();
        if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const tile = this.screenToTile(e.clientX, e.clientY);
          if (!this.hoverTile || this.hoverTile.x !== tile.x || this.hoverTile.y !== tile.y) {
            this.hoverTile = tile;
            if (this.cb.onHoverTile) this.cb.onHoverTile(tile);
          }
        }
      });

      const endPointer = (e) => {
        this.activePointers.delete(e.pointerId);
        if (this.activePointers.size < 2) this.pinchDist = null;
        if (e.type === 'pointercancel') {
          if (e.pointerId === this.downPointerId || this.activePointers.size === 0) {
            this.isDragging = false;
            this.downPointerId = null;
          }
          return;
        }
        if (!this.isDragging || e.pointerId !== this.downPointerId) return;
        const wasDrag = this.dragMoved;
        this.isDragging = false;
        this.downPointerId = null;
        const isPrimaryTap = e.pointerType === 'touch' || e.pointerType === 'pen' || e.button === 0 || e.button === -1;
        if (!wasDrag && isPrimaryTap) {
          // Use touch-down coordinate (dragStart) so thumb roll during lift-off never shifts the tapped tile!
          const tapX = this.dragStart ? this.dragStart.x : e.clientX;
          const tapY = this.dragStart ? this.dragStart.y : e.clientY;
          const rect = this.canvas.getBoundingClientRect();
          const insideCanvas = tapX >= rect.left && tapX <= rect.right && tapY >= rect.top && tapY <= rect.bottom;
          if (e.target === this.canvas || insideCanvas) {
            const tile = this.screenToTile(tapX, tapY, this.dragStartView || null);
            this.dragStartView = null;
            if (this.cb.onClickTile) this.cb.onClickTile(tile);
          }
        }
      };
      window.addEventListener('pointerup', endPointer);
      window.addEventListener('pointercancel', endPointer);

      this.canvas.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (this.cb.onRightClick) this.cb.onRightClick();
      });

      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        const nextZoom = Math.max(0.5, Math.min(2.0, this.zoom * factor));
        const wx = (mx - this.camX) / this.zoom;
        const wy = (my - this.camY) / this.zoom;
        this.zoom = nextZoom;
        this.camX = mx - wx * this.zoom;
        this.camY = my - wy * this.zoom;
      }, { passive: false });
    }

    addFloat(tileX, tileY, text, color = '#fff', big = false) {
      this.floats.push({
        x: (tileX + 0.5) * TILE + (Math.random() - 0.5) * 14,
        y: (tileY + 0.2) * TILE,
        text, color, life: 1.3, maxLife: 1.3, big,
      });
    }

    addBurst(tileX, tileY, color = '#ff9933', count = 14) {
      const cx = (tileX + 0.5) * TILE;
      const cy = (tileY + 0.5) * TILE;
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 45 + Math.random() * 110;
        this.particles.push({
          x: cx, y: cy, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
          color, size: 2.5 + Math.random() * 3.5, life: 0.45 + Math.random() * 0.25, maxLife: 0.7,
        });
      }
    }

    addBeam(x1, y1, x2, y2, color = '#facc15') {
      this.beams.push({
        x1: (x1 + 0.5) * TILE, y1: (y1 + 0.5) * TILE,
        x2: (x2 + 0.5) * TILE, y2: (y2 + 0.5) * TILE,
        color, life: 0.3, maxLife: 0.3,
      });
    }

    addRing(tileX, tileY, maxRadiusTiles, color = '#ff6b2b') {
      this.rings.push({
        x: (tileX + 0.5) * TILE, y: (tileY + 0.5) * TILE,
        r: 8, maxR: (maxRadiusTiles + 0.5) * TILE,
        color, life: 0.45, maxLife: 0.45,
      });
    }

    triggerShake(amount = 6) {
      this.shake = Math.max(this.shake, amount);
    }

    syncVisualPositions(units, instant = false) {
      for (const u of units) {
        if (!this.visualPos[u.uid] || instant) this.visualPos[u.uid] = { x: u.x, y: u.y };
      }
    }

    start() {
      if (this.rafId) return;
      this.lastTime = performance.now();
      const loop = (now) => {
        const dt = Math.min(0.05, (now - this.lastTime) / 1000);
        this.lastTime = now;
        this.update(dt);
        this.draw(now / 1000);
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    }

    update(dt) {
      const all = window.Emberfall.STATE.getAllUnits();
      for (const u of all) {
        if (!this.visualPos[u.uid]) this.visualPos[u.uid] = { x: u.x, y: u.y };
        else {
          const v = this.visualPos[u.uid];
          const k = Math.min(1, dt * 12);
          v.x += (u.x - v.x) * k;
          v.y += (u.y - v.y) * k;
        }
      }
      if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 22);
      this.floats = this.floats.filter((f) => { f.life -= dt; f.y -= dt * 32; return f.life > 0; });
      this.particles = this.particles.filter((p) => { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.92; p.vy *= 0.92; return p.life > 0; });
      this.beams = this.beams.filter((b) => { b.life -= dt; return b.life > 0; });
      this.rings = this.rings.filter((r) => { r.life -= dt; r.r = r.maxR * (1 - r.life / r.maxLife); return r.life > 0; });
    }

    draw(time) {
      const state = window.Emberfall.STATE.getState();
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width >= 10 && rect.height >= 10 && (Math.abs(rect.width - this.viewW) > 0.5 || Math.abs(rect.height - this.viewH) > 0.5 || Math.abs(this.canvas.width - Math.round(rect.width * Math.min(window.devicePixelRatio || 1, 2))) > 1)) {
        this.resize();
      }
      if (this.viewW < 10 || this.viewH < 10) return;
      const ctx = this.ctx;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = '#09080d';
      ctx.fillRect(0, 0, this.viewW, this.viewH);

      if (!state.floor) { ctx.restore(); return; }

      const sx = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
      const sy = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
      this._lastView = { left: rect.left, top: rect.top, width: rect.width, height: rect.height, camX: this.camX, camY: this.camY, zoom: this.zoom };
      ctx.translate(this.camX + sx, this.camY + sy);
      ctx.scale(this.zoom, this.zoom);

      const floor = state.floor;

      // Board shadow
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = 40;
      ctx.fillStyle = '#050408';
      ctx.fillRect(0, 0, floor.width * TILE, floor.height * TILE);
      ctx.restore();

      // 1. Open arena tiles (NO fog of war!)
      for (let y = 0; y < floor.height; y++) {
        for (let x = 0; x < floor.width; x++) {
          this.drawTile(ctx, x, y, floor.rows[y][x], time);
        }
      }

      // 2. Highlight 4 Corner 3x3 Safe Zones & Shops
      this.drawSafeZones(ctx, floor, time);

      // 3. Central Evil Wizard Sanctum ring
      if (floor.evilWizardPos) {
        const wx = (floor.evilWizardPos.x + 0.5) * TILE;
        const wy = (floor.evilWizardPos.y + 0.5) * TILE;
        const pulse = 0.5 + 0.5 * Math.sin(time * 2.5);
        ctx.save();
        ctx.strokeStyle = `rgba(239, 68, 68, ${0.4 + pulse * 0.35})`;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.arc(wx, wy, TILE * 1.65, time * 0.25, time * 0.25 + Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 4. Braziers
      for (const b of floor.braziers || []) this.drawBrazier(ctx, b.x, b.y, time);

      // 5. Tactical Overlays
      this.drawOverlays(ctx, time, state);

      // 6. Ground Loot Drops (color-coded green/blue/purple bags!)
      for (const loot of state.groundLoot || []) this.drawLootDrop(ctx, loot, time);

      // 7. Units sorted by visual Y
      const active = window.Emberfall.STATE.getActiveUnit();
      const units = window.Emberfall.STATE.getAllUnits()
        .filter((u) => window.Emberfall.ENGINE.isAlive(u))
        .sort((a, b) => (this.visualPos[a.uid]?.y ?? a.y) - (this.visualPos[b.uid]?.y ?? b.y));
      for (const u of units) this.drawUnit(ctx, u, active && active.uid === u.uid, time);

      // 8. Warm torch glow
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const b of floor.braziers || []) {
        const flick = Math.sin(time * 7 + b.x * 3 + b.y) * 0.08;
        const cx = (b.x + 0.5) * TILE;
        const cy = (b.y + 0.5) * TILE;
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, TILE * 2.4);
        grad.addColorStop(0, `rgba(255, 165, 66, ${0.18 + flickerOr(flick)})`);
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, TILE * 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 9. Beams, Rings, Particles
      for (const b of this.beams) {
        const alpha = b.life / b.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = b.color;
        ctx.lineWidth = 5 * alpha + 2;
        ctx.shadowColor = b.color;
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.moveTo(b.x1, b.y1);
        ctx.lineTo(b.x2, b.y2);
        ctx.stroke();
        ctx.restore();
      }
      for (const r of this.rings) {
        const alpha = r.life / r.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha * 0.85;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = r.color;
        ctx.globalAlpha = alpha * 0.16;
        ctx.fill();
        ctx.restore();
      }
      for (const p of this.particles) {
        const alpha = p.life / p.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * alpha, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 10. Hover frame
      if (this.hoverTile && this.hoverTile.x >= 0 && this.hoverTile.y >= 0 && this.hoverTile.x < floor.width && this.hoverTile.y < floor.height) {
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.8)';
        ctx.lineWidth = 2;
        ctx.strokeRect(this.hoverTile.x * TILE + 2, this.hoverTile.y * TILE + 2, TILE - 4, TILE - 4);
      }

      // 11. Floating text
      for (const f of this.floats) {
        const alpha = Math.min(1, (f.life / f.maxLife) * 1.6);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = `700 ${f.big ? 19 : 14}px Georgia, serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(0,0,0,0.88)';
        ctx.strokeText(f.text, f.x, f.y);
        ctx.fillStyle = f.color;
        ctx.fillText(f.text, f.x, f.y);
        ctx.restore();
      }

      ctx.restore();
    }

    drawTile(ctx, x, y, ch, time) {
      const px = x * TILE;
      const py = y * TILE;
      const h = hash2(x, y);

      if (ch === '#') {
        ctx.fillStyle = '#181421';
        ctx.fillRect(px, py, TILE, TILE);
        ctx.fillStyle = '#383044';
        ctx.fillRect(px + 2, py + 2, TILE - 4, TILE - 10);
        ctx.strokeStyle = '#50465f';
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 2.5, py + 2.5, TILE - 5, TILE - 11);
        return;
      }

      ctx.fillStyle = (x + y) % 2 === 0 ? '#24212b' : '#201d26';
      ctx.fillRect(px, py, TILE, TILE);

      if (ch === 'm') {
        ctx.fillStyle = '#1f2e24';
        ctx.fillRect(px + 1, py + 1, TILE - 2, TILE - 2);
      } else if (ch === 's') {
        ctx.fillStyle = '#1f2a33';
        ctx.fillRect(px + 1, py + 1, TILE - 2, TILE - 2);
      } else if (ch === 'r') {
        ctx.fillStyle = '#471b24';
        ctx.fillRect(px + 1, py + 1, TILE - 2, TILE - 2);
      } else if (ch === 'R') {
        ctx.fillStyle = '#5f1922';
        ctx.fillRect(px + 1, py + 1, TILE - 2, TILE - 2);
        ctx.strokeStyle = 'rgba(212, 175, 55, 0.25)';
        ctx.strokeRect(px + 4, py + 4, TILE - 8, TILE - 8);
      }

      ctx.strokeStyle = 'rgba(0,0,0,0.34)';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);
      if (h > 0.68) {
        ctx.fillStyle = 'rgba(255,255,255,0.03)';
        ctx.fillRect(px + 6 + (h - 0.68) * 60, py + 10, 6, 3);
      }

      if (ch === 'p') {
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath();
        ctx.ellipse(px + TILE / 2 + 2, py + TILE / 2 + 7, 17, 12, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1d1924';
        ctx.fillRect(px + 10, py + 9, TILE - 20, TILE - 16);
        ctx.fillStyle = '#423a4f';
        ctx.fillRect(px + 8, py + 5, TILE - 16, TILE - 21);
        ctx.strokeStyle = '#605673';
        ctx.strokeRect(px + 8.5, py + 5.5, TILE - 17, TILE - 22);
      }
    }

    drawSafeZones(ctx, floor, time) {
      for (const z of floor.safeZones || []) {
        const px = z.x1 * TILE;
        const py = z.y1 * TILE;
        const w = (z.x2 - z.x1 + 1) * TILE;
        const h = (z.y2 - z.y1 + 1) * TILE;
        const pulse = 0.5 + 0.5 * Math.sin(time * 2.5);

        ctx.save();
        ctx.fillStyle = `${z.color}18`;
        ctx.fillRect(px, py, w, h);
        ctx.strokeStyle = z.color;
        ctx.globalAlpha = 0.6 + pulse * 0.3;
        ctx.lineWidth = 2.5;
        ctx.setLineDash([7, 4]);
        ctx.strokeRect(px + 2, py + 2, w - 4, h - 4);
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        // Shop badge inside corner
        const sx = (z.shop.x + 0.5) * TILE;
        const sy = (z.shop.y + 0.5) * TILE;
        ctx.font = '18px "Segoe UI Emoji", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('🛒', sx, sy - 2);
        ctx.font = 'bold 9px sans-serif';
        ctx.fillStyle = z.color;
        ctx.fillText('SHOP', sx, sy + 14);

        // Safe-Zone Portal tile (teleports to any of the other 3 corners!)
        if (z.portal) {
          const tx = (z.portal.x + 0.5) * TILE;
          const ty = (z.portal.y + 0.5) * TILE;
          ctx.beginPath();
          ctx.arc(tx, ty, TILE * (0.34 + pulse * 0.05), 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(139, 92, 246, 0.28)';
          ctx.fill();
          ctx.strokeStyle = '#c4b5fd';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.font = '16px "Segoe UI Emoji", sans-serif';
          ctx.fillText('🌀', tx, ty - 1);
          ctx.font = 'bold 8px sans-serif';
          ctx.fillStyle = '#e9d5ff';
          ctx.fillText('PORTAL', tx, ty + 14);
        }

        // Safe zone label
        ctx.font = 'bold 9px sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.fillText('SAFE 3×3', px + w / 2, z.y1 < 5 ? py + h - 7 : py + 10);
        ctx.restore();
      }
    }

    drawLootDrop(ctx, loot, time) {
      const bob = Math.sin(time * 4 + loot.x + loot.y) * 2.2;
      const cx = (loot.x + 0.5) * TILE;
      const cy = (loot.y + 0.5) * TILE + bob;
      const tierCol = window.Emberfall.RULES.TIER_COLORS[loot.tier] || '#fbbf24';
      ctx.save();
      const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 20);
      grad.addColorStop(0, `${tierCol}66`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, 20, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = '18px "Segoe UI Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(loot.items?.length ? '🎁' : '💰', cx, cy);
      ctx.font = 'bold 9px sans-serif';
      ctx.fillStyle = '#fde68a';
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 2.5;
      ctx.strokeText(`${loot.gold}g`, cx, cy + 15);
      ctx.fillText(`${loot.gold}g`, cx, cy + 15);
      ctx.restore();
    }

    drawBrazier(ctx, x, y, time) {
      const cx = (x + 0.5) * TILE;
      const cy = (y + 0.5) * TILE;
      const flick = Math.sin(time * 10 + x * 4) * 1.5;
      ctx.save();
      ctx.fillStyle = '#2c2623';
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#6c5a46';
      ctx.stroke();
      ctx.fillStyle = '#f97316';
      ctx.beginPath();
      ctx.arc(cx, cy - 1, 5 + flick * 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(cx, cy - 2, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    drawOverlays(ctx, time) {
      const ov = this.overlays;
      const pulse = 0.5 + 0.5 * Math.sin(time * 4);
      if (ov.mode === 'move') {
        for (const key of Object.keys(ov.reachable || {})) {
          const [x, y] = key.split(',').map(Number);
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.34)';
          ctx.lineWidth = 1;
          ctx.strokeRect(x * TILE + 2.5, y * TILE + 2.5, TILE - 5, TILE - 5);
        }
        if (ov.pathPreview?.length) {
          const active = window.Emberfall.STATE.getActiveUnit();
          if (active) {
            ctx.save();
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 3;
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            ctx.moveTo((active.x + 0.5) * TILE, (active.y + 0.5) * TILE);
            for (const step of ov.pathPreview) ctx.lineTo((step.x + 0.5) * TILE, (step.y + 0.5) * TILE);
            ctx.stroke();
            ctx.setLineDash([]);
            const last = ov.pathPreview[ov.pathPreview.length - 1];
            ctx.fillStyle = '#120e18';
            ctx.beginPath();
            ctx.arc((last.x + 0.5) * TILE, (last.y + 0.5) * TILE - 16, 10, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.fillStyle = '#fef08a';
            ctx.font = 'bold 10px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`${ov.pathCost}`, (last.x + 0.5) * TILE, (last.y + 0.5) * TILE - 16);
            ctx.restore();
          }
        }
      } else if (ov.mode === 'attack' || ov.mode === 'spell') {
        for (const [key, color] of Object.entries(ov.targetTiles || {})) {
          const [x, y] = key.split(',').map(Number);
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.25 + pulse * 0.12;
          ctx.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
          ctx.globalAlpha = 0.9;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.strokeRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
          ctx.globalAlpha = 1;
        }
        if (ov.aoeRadius > 0 && this.hoverTile) {
          const hx = this.hoverTile.x;
          const hy = this.hoverTile.y;
          if (!ov.aoeValidTiles || ov.aoeValidTiles[`${hx},${hy}`]) {
            for (let dy = -ov.aoeRadius; dy <= ov.aoeRadius; dy++) {
              for (let dx = -ov.aoeRadius; dx <= ov.aoeRadius; dx++) {
                ctx.fillStyle = ov.aoeColor;
                ctx.globalAlpha = 0.26 + pulse * 0.1;
                ctx.fillRect((hx + dx) * TILE + 2, (hy + dy) * TILE + 2, TILE - 4, TILE - 4);
                ctx.globalAlpha = 1;
              }
            }
          }
        }
      }
    }

    drawUnit(ctx, u, isActive, time) {
      const vp = this.visualPos[u.uid] || { x: u.x, y: u.y };
      const bob = Math.sin(time * 3 + u.x * 0.7) * 1.4;
      const cx = (vp.x + 0.5) * TILE;
      const cy = (vp.y + 0.5) * TILE + bob;
      const r = u.isBoss ? 22 : (u.tier === 'purple' ? 19 : 16);
      const tierColor = u.team === 'enemy' ? (window.Emberfall.RULES.TIER_COLORS[u.tier] || u.color) : u.color;

      ctx.save();
      if (isActive) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(time * 1.8);
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 3;
        ctx.setLineDash([10, 6]);
        ctx.beginPath();
        ctx.arc(0, 0, r + 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Drop shadow
      ctx.fillStyle = 'rgba(0,0,0,0.52)';
      ctx.beginPath();
      ctx.ellipse(cx, (vp.y + 0.5) * TILE + r - 2, r * 0.88, r * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();

      // Token body
      ctx.globalAlpha = window.Emberfall.ENGINE.hasStatus(u, 'hidden') ? 0.62 : 1;
      const grad = ctx.createRadialGradient(cx - 4, cy - 5, 2, cx, cy, r);
      grad.addColorStop(0, u.team === 'player' ? u.color : tierColor);
      grad.addColorStop(1, u.team === 'player' ? '#14101d' : '#130c14');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      // Crisp tier / player border ring
      ctx.strokeStyle = isActive ? '#fde047' : (u.team === 'player' ? '#ffffff' : tierColor);
      ctx.lineWidth = u.isBoss ? 3.5 : 2.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      // Icon
      ctx.font = `${u.isBoss ? 22 : 16}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(u.icon, cx, cy + 1);
      ctx.globalAlpha = 1;

      // HP bar
      const bw = u.isBoss ? 44 : 32;
      const bx = cx - bw / 2;
      const by = (vp.y + 0.5) * TILE + r + 1;
      const pct = Math.max(0, Math.min(1, u.hp / Math.max(1, u.maxHp)));
      ctx.fillStyle = 'rgba(0,0,0,0.85)';
      ctx.fillRect(bx - 1, by - 1, bw + 2, 6);
      ctx.fillStyle = u.team === 'player' ? (pct > 0.5 ? '#4ade80' : pct > 0.25 ? '#facc15' : '#ef4444') : tierColor;
      ctx.fillRect(bx, by, bw * pct, 4);

      // Player short name tag or Boss label
      if (u.team === 'player') {
        ctx.font = 'bold 9.5px sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeStyle = 'rgba(0,0,0,0.92)';
        ctx.lineWidth = 3;
        const shortName = u.name.split(' ')[0];
        ctx.strokeText(shortName, cx, (vp.y + 0.5) * TILE - r - 5);
        ctx.fillStyle = '#fde68a';
        ctx.fillText(shortName, cx, (vp.y + 0.5) * TILE - r - 5);
      } else if (u.isBoss) {
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#000';
        ctx.lineWidth = 3;
        ctx.strokeText('EVIL WIZARD', cx, (vp.y + 0.5) * TILE - r - 6);
        ctx.fillStyle = '#fca5a5';
        ctx.fillText('EVIL WIZARD', cx, (vp.y + 0.5) * TILE - r - 6);
      }

      if (u.team === 'player' && u.pendingLevelUp) {
        ctx.font = 'bold 11px sans-serif';
        ctx.fillStyle = '#fde047';
        ctx.fillText('▲', cx + r - 1, cy - r + 1);
      }

      ctx.restore();
    }
  }

  function flickerOr(v) {
    return v;
  }

  window.Emberfall.TacticalRenderer = TacticalRenderer;
})();
