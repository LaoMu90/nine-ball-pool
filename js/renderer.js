/**
 * NineBall Pool — High-DPI Responsive HTML5 Canvas Renderer
 * Supports automatic Portrait (vertical table) and Landscape (horizontal table) layouts,
 * realistic wooden rails, emerald baize felt, 3D-shaded WPA balls (incl. striped Ball 9),
 * analytical aiming lines, ghost ball, and animated cue stick.
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class TableRenderer {
    constructor(canvas, physics) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.physics = physics;
      this.cfg = NineBall.CONFIG;

      // Layout metrics (updated on resize)
      this.cssWidth = 360;
      this.cssHeight = 640;
      this.dpr = 1;
      this.isLandscape = false;
      this.scale = 20;
      this.originX = 180;
      this.originY = 320;

      // Pre-rendered subtle felt texture pattern
      this.feltPattern = this._createFeltPattern();
      this.time = 0;
    }

    _createFeltPattern() {
      const off = document.createElement('canvas');
      off.width = 64;
      off.height = 64;
      const octx = off.getContext('2d');
      octx.fillStyle = '#0c6b48';
      octx.fillRect(0, 0, 64, 64);

      // Subtle baize grain noise
      for (let i = 0; i < 420; i++) {
        const x = Math.random() * 64;
        const y = Math.random() * 64;
        const bright = Math.random() > 0.5;
        octx.fillStyle = bright ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.035)';
        octx.fillRect(x, y, 1.5, 1.5);
      }
      return this.ctx.createPattern(off, 'repeat');
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      this.cssWidth = Math.max(100, Math.floor(rect.width));
      this.cssHeight = Math.max(100, Math.floor(rect.height));
      this.dpr = Math.min(global.devicePixelRatio || 1, 3);

      this.canvas.width = Math.floor(this.cssWidth * this.dpr);
      this.canvas.height = Math.floor(this.cssHeight * this.dpr);
      this.canvas.style.width = `${this.cssWidth}px`;
      this.canvas.style.height = `${this.cssHeight}px`;

      // Choose Portrait (vertical table) or Landscape (horizontal table)
      this.isLandscape = this.cssWidth > this.cssHeight * 1.12;

      const { TABLE_W, TABLE_H, RAIL_THICKNESS } = this.cfg;
      const totalWorldW = TABLE_W + RAIL_THICKNESS * 2 + 0.5;
      const totalWorldH = TABLE_H + RAIL_THICKNESS * 2 + 0.5;

      const padX = 12;
      const padY = 12;
      const availW = Math.max(80, this.cssWidth - padX * 2);
      const availH = Math.max(80, this.cssHeight - padY * 2);

      if (this.isLandscape) {
        // Table rotated +90 deg: world H runs horizontally, world W runs vertically
        this.scale = Math.min(availW / totalWorldH, availH / totalWorldW);
      } else {
        this.scale = Math.min(availW / totalWorldW, availH / totalWorldH);
      }

      this.originX = this.cssWidth / 2;
      this.originY = this.cssHeight / 2;
    }

    /** Convert client (pointer) coordinates to canonical world coordinates */
    screenToWorld(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;

      if (this.isLandscape) {
        return {
          x: (sy - this.originY) / this.scale,
          y: -(sx - this.originX) / this.scale,
        };
      }
      return {
        x: (sx - this.originX) / this.scale,
        y: (sy - this.originY) / this.scale,
      };
    }

    /** Convert canonical world coordinates to canvas-local CSS pixels */
    worldToScreen(wx, wy) {
      if (this.isLandscape) {
        return {
          x: this.originX - wy * this.scale,
          y: this.originY + wx * this.scale,
        };
      }
      return {
        x: this.originX + wx * this.scale,
        y: this.originY + wy * this.scale,
      };
    }

    /**
     * Render complete scene
     * @param {object} state - { phase, aimAngle, power, canControl, lowestBall,
     *                           draggingCueBall, dragPreviewPos, dragValid, isBreakShot,
     *                           cueStrikeProgress, showAim }
     */
    render(state, dt = 1 / 60) {
      this.time += dt;
      const ctx = this.ctx;

      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);

      // Move into canonical world coordinate space
      ctx.translate(this.originX, this.originY);
      if (this.isLandscape) {
        ctx.rotate(Math.PI / 2);
      }
      ctx.scale(this.scale, this.scale);

      this._drawWoodenFrame(ctx);
      this._drawFeltSurface(ctx, state);
      this._drawCushions(ctx);
      this._drawPockets(ctx);
      this._drawPocketAnims(ctx);
      this._drawTargetBallHalo(ctx, state);

      // Draw aiming guide underneath balls (only when room aimAssist is enabled)
      if (state.showAim && state.aimAssist !== false && !this.physics.isMoving) {
        const guide = this.physics.computeAimGuide(
          state.aimAngle,
          state.lowestBall,
          state.spinX || 0,
          state.spinY || 0
        );
        if (guide) {
          this._drawAimGuide(ctx, guide);
        }
      }

      this._drawBalls(ctx, state);

      // Draw Ball-in-Hand placement cue halo
      if (
        (state.phase === 'BALL_IN_HAND' || state.phase === 'BREAK_PLACE') &&
        state.canControl &&
        !this.physics.isMoving
      ) {
        this._drawBallInHandIndicator(ctx, state);
      }

      // Draw Cue Stick when aiming or right after strike
      if (state.showAim && !this.physics.isMoving) {
        this._drawCueStick(ctx, state.aimAngle, state.power, 0, null, state.spinX || 0);
      } else if (this.physics.cueStrikeFlash > 0 && state.lastShotCuePos) {
        this._drawCueStick(
          ctx,
          state.aimAngle,
          0,
          this.physics.cueStrikeFlash,
          state.lastShotCuePos,
          state.spinX || 0
        );
      }

      ctx.restore();
    }

    _drawWoodenFrame(ctx) {
      const { HALF_W: hw, HALF_H: hh, RAIL_THICKNESS: rt } = this.cfg;
      const outerW = (hw + rt) * 2;
      const outerH = (hh + rt) * 2;
      const cornerR = 1.15;

      // Drop shadow under table
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 8;
      this._roundRect(ctx, -hw - rt, -hh - rt, outerW, outerH, cornerR);
      const woodGrad = ctx.createLinearGradient(-hw - rt, -hh - rt, hw + rt, hh + rt);
      woodGrad.addColorStop(0, '#5c2c16');
      woodGrad.addColorStop(0.28, '#3f1c0e');
      woodGrad.addColorStop(0.55, '#68341c');
      woodGrad.addColorStop(0.82, '#3a180b');
      woodGrad.addColorStop(1, '#4f2412');
      ctx.fillStyle = woodGrad;
      ctx.fill();
      ctx.restore();

      // Outer polished wood bevel highlight
      this._roundRect(ctx, -hw - rt, -hh - rt, outerW, outerH, cornerR);
      ctx.lineWidth = 0.12;
      ctx.strokeStyle = 'rgba(255, 208, 156, 0.24)';
      ctx.stroke();

      // Inner recessed wooden bezel
      this._roundRect(ctx, -hw - rt + 0.35, -hh - rt + 0.35, outerW - 0.7, outerH - 0.7, cornerR * 0.7);
      ctx.lineWidth = 0.08;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.stroke();

      // Corner & side metallic brass plates
      this._drawBrassPlates(ctx);

      // Inlaid mother-of-pearl diamond sights along all 4 rails
      this._drawRailDiamonds(ctx);
    }

    _drawBrassPlates(ctx) {
      const { HALF_W: hw, HALF_H: hh, RAIL_THICKNESS: rt } = this.cfg;
      const corners = [
        { x: -hw - rt, y: -hh - rt, sx: 1, sy: 1 },
        { x:  hw + rt, y: -hh - rt, sx: -1, sy: 1 },
        { x: -hw - rt, y:  hh + rt, sx: 1, sy: -1 },
        { x:  hw + rt, y:  hh + rt, sx: -1, sy: -1 },
      ];

      for (const c of corners) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.scale(c.sx, c.sy);
        ctx.beginPath();
        ctx.moveTo(0, 1.85);
        ctx.lineTo(0, 1.0);
        ctx.quadraticCurveTo(0, 0, 1.0, 0);
        ctx.lineTo(1.85, 0);
        ctx.lineTo(1.85, 0.42);
        ctx.lineTo(0.42, 0.42);
        ctx.lineTo(0.42, 1.85);
        ctx.closePath();

        const brass = ctx.createLinearGradient(0, 0, 1.8, 1.8);
        brass.addColorStop(0, '#f3d17c');
        brass.addColorStop(0.5, '#b8862d');
        brass.addColorStop(1, '#7a5417');
        ctx.fillStyle = brass;
        ctx.fill();
        ctx.restore();
      }

      // Side pocket brass plates
      const sideX = [-hw - rt, hw + rt - 0.38];
      for (const x of sideX) {
        const brass = ctx.createLinearGradient(x, -1.0, x + 0.38, 1.0);
        brass.addColorStop(0, '#e5c168');
        brass.addColorStop(0.5, '#a87825');
        brass.addColorStop(1, '#e5c168');
        ctx.fillStyle = brass;
        this._roundRect(ctx, x, -0.95, 0.38, 1.9, 0.12);
        ctx.fill();
      }
    }

    _drawRailDiamonds(ctx) {
      const { HALF_W: hw, HALF_H: hh, RAIL_THICKNESS: rt } = this.cfg;
      const offsetW = hw + rt * 0.56;
      const offsetH = hh + rt * 0.56;
      const s = 0.13;

      const drawDiamond = (x, y) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.lineTo(s * 0.72, 0);
        ctx.lineTo(0, s);
        ctx.lineTo(-s * 0.72, 0);
        ctx.closePath();
        ctx.fillStyle = '#fef3c7';
        ctx.fill();
        ctx.lineWidth = 0.03;
        ctx.strokeStyle = 'rgba(0,0,0,0.45)';
        ctx.stroke();
        ctx.restore();
      };

      // Top & bottom rail diamonds (3 each)
      for (let i = 1; i <= 3; i++) {
        const x = -hw + (i * hw * 2) / 4;
        drawDiamond(x, -offsetH);
        drawDiamond(x, offsetH);
      }
      // Left & right rail diamonds (3 upper, 3 lower)
      for (let i = 1; i <= 3; i++) {
        const yTop = -hh + (i * hh) / 4;
        const yBot = (i * hh) / 4;
        drawDiamond(-offsetW, yTop);
        drawDiamond(offsetW, yTop);
        drawDiamond(-offsetW, yBot);
        drawDiamond(offsetW, yBot);
      }
    }

    _drawFeltSurface(ctx, state) {
      const { HALF_W: hw, HALF_H: hh, FOOT_SPOT, HEAD_SPOT, HEAD_STRING_Y } = this.cfg;
      const pad = 0.65;

      // Felt base (slightly under cushions so pocket mouths show felt)
      ctx.save();
      ctx.fillStyle = this.feltPattern || '#0c6b48';
      ctx.fillRect(-hw - pad, -hh - pad, (hw + pad) * 2, (hh + pad) * 2);

      // Overhead billiard lamp radial lighting
      const light = ctx.createRadialGradient(0, 0, 1.5, 0, 0, hh * 1.15);
      light.addColorStop(0, 'rgba(34, 197, 134, 0.28)');
      light.addColorStop(0.55, 'rgba(10, 92, 62, 0.08)');
      light.addColorStop(1, 'rgba(2, 24, 16, 0.42)');
      ctx.fillStyle = light;
      ctx.fillRect(-hw - pad, -hh - pad, (hw + pad) * 2, (hh + pad) * 2);

      // Kitchen highlight zone before Break Shot
      if (state.phase === 'BREAK_PLACE' && state.canControl) {
        ctx.fillStyle = 'rgba(250, 204, 21, 0.07)';
        ctx.fillRect(-hw, HEAD_STRING_Y, hw * 2, hh - HEAD_STRING_Y);
      }

      // Head String (Baulk Line)
      ctx.beginPath();
      ctx.moveTo(-hw, HEAD_STRING_Y);
      ctx.lineTo(hw, HEAD_STRING_Y);
      ctx.lineWidth = 0.055;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.stroke();

      // Spots (Foot Spot, Center Spot, Head Spot)
      const drawSpot = (x, y, highlight) => {
        ctx.beginPath();
        ctx.arc(x, y, 0.13, 0, Math.PI * 2);
        ctx.fillStyle = highlight ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.28)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, 0.05, 0, Math.PI * 2);
        ctx.fillStyle = '#064e3b';
        ctx.fill();
      };
      drawSpot(FOOT_SPOT.x, FOOT_SPOT.y, true);
      drawSpot(0, 0, false);
      drawSpot(HEAD_SPOT.x, HEAD_SPOT.y, false);

      ctx.restore();
    }

    _drawCushions(ctx) {
      const cushions = this.physics.cushions;
      for (const c of cushions) {
        const v = c.verts;

        // Soft inner rail shadow onto felt
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetX = c.normal.x * 2.5;
        ctx.shadowOffsetY = c.normal.y * 2.5;

        ctx.beginPath();
        ctx.moveTo(v[0].x, v[0].y);
        for (let i = 1; i < v.length; i++) {
          ctx.lineTo(v[i].x, v[i].y);
        }
        ctx.closePath();

        // Rich darker emerald cushion rubber
        ctx.fillStyle = '#085338';
        ctx.fill();
        ctx.restore();

        // Cushion bevel highlight along inner playing nose
        ctx.beginPath();
        ctx.moveTo(v[0].x, v[0].y);
        for (let i = 1; i < v.length; i++) {
          ctx.lineTo(v[i].x, v[i].y);
        }
        ctx.closePath();
        ctx.lineWidth = 0.07;
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.25)';
        ctx.stroke();

        // Crisp nose highlight line
        ctx.beginPath();
        ctx.moveTo(c.inner[0].x, c.inner[0].y);
        ctx.lineTo(c.inner[1].x, c.inner[1].y);
        ctx.lineWidth = 0.08;
        ctx.strokeStyle = 'rgba(110, 231, 183, 0.28)';
        ctx.stroke();
      }
    }

    _drawPockets(ctx) {
      const { POCKETS } = this.cfg;
      for (const p of POCKETS) {
        // Outer dark leather surround
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 1.14, 0, Math.PI * 2);
        ctx.fillStyle = '#1c120c';
        ctx.fill();

        // Deep pocket hole with radial depth gradient
        const grad = ctx.createRadialGradient(
          p.x - p.r * 0.15,
          p.y - p.r * 0.15,
          p.r * 0.1,
          p.x,
          p.y,
          p.r
        );
        grad.addColorStop(0, '#020202');
        grad.addColorStop(0.72, '#09090b');
        grad.addColorStop(1, '#261710');

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();

        // Inner lip rim
        ctx.lineWidth = 0.06;
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.stroke();
      }
    }

    _drawPocketAnims(ctx) {
      const { BALL_RADIUS: R } = this.cfg;
      for (const anim of this.physics.pocketAnims) {
        const t = Math.min(1, anim.progress);
        const ease = 1 - Math.pow(1 - t, 2);
        const x = anim.startX + (anim.pocketX - anim.startX) * ease;
        const y = anim.startY + (anim.pocketY - anim.startY) * ease;
        const scale = 1 - ease * 0.55;
        const alpha = 1 - ease * 0.9;

        ctx.save();
        ctx.globalAlpha = Math.max(0, alpha);
        this._drawSingleBall(ctx, anim.id, x, y, R * scale, 0, 0, false);
        ctx.restore();
      }
    }

    _drawTargetBallHalo(ctx, state) {
      if (state.phase === 'GAME_OVER') return;
      const highlightId = state.lowestBall || state.secretTargetBall || null;
      if (!highlightId) return;
      const b = this.physics.balls.get(highlightId);
      if (!b || b.pocketed) return;

      const { BALL_RADIUS: R } = this.cfg;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 4.5);
      const rgb = state.secretTargetBall && !state.lowestBall ? '56, 189, 248' : '250, 204, 21';

      ctx.save();
      ctx.beginPath();
      ctx.arc(b.x, b.y, R + 0.13 + pulse * 0.09, 0, Math.PI * 2);
      ctx.lineWidth = 0.07;
      ctx.strokeStyle = `rgba(${rgb}, ${0.35 + pulse * 0.45})`;
      ctx.stroke();
      ctx.restore();
    }

    _drawAimGuide(ctx, guide) {
      const { BALL_RADIUS: R } = this.cfg;
      const isLegal = guide.isLegalTarget;
      const primaryColor = isLegal ? 'rgba(255, 255, 255, 0.85)' : 'rgba(248, 113, 113, 0.88)';
      const targetColor = isLegal ? 'rgba(52, 211, 153, 0.92)' : 'rgba(239, 68, 68, 0.92)';

      ctx.save();

      // 1. Cue ball aiming path (dashed white line)
      ctx.beginPath();
      ctx.setLineDash([0.24, 0.2]);
      ctx.moveTo(guide.cueStart.x, guide.cueStart.y);
      ctx.lineTo(guide.ghost.x, guide.ghost.y);
      ctx.lineWidth = 0.065;
      ctx.strokeStyle = primaryColor;
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Ghost ball circle at impact point
      ctx.beginPath();
      ctx.arc(guide.ghost.x, guide.ghost.y, R, 0, Math.PI * 2);
      ctx.fillStyle = isLegal ? 'rgba(255, 255, 255, 0.14)' : 'rgba(239, 68, 68, 0.2)';
      ctx.fill();
      ctx.lineWidth = 0.06;
      ctx.strokeStyle = primaryColor;
      ctx.stroke();

      // 3. Target object ball trajectory line + directional chevron
      if (guide.targetLine) {
        const tl = guide.targetLine;
        const grad = ctx.createLinearGradient(tl.x1, tl.y1, tl.x2, tl.y2);
        grad.addColorStop(0, targetColor);
        grad.addColorStop(1, isLegal ? 'rgba(52, 211, 153, 0.08)' : 'rgba(239, 68, 68, 0.08)');

        ctx.beginPath();
        ctx.moveTo(tl.x1, tl.y1);
        ctx.lineTo(tl.x2, tl.y2);
        ctx.lineWidth = 0.085;
        ctx.strokeStyle = grad;
        ctx.stroke();

        // Small arrowhead along target direction
        const ang = Math.atan2(tl.y2 - tl.y1, tl.x2 - tl.x1);
        const len = Math.hypot(tl.x2 - tl.x1, tl.y2 - tl.y1);
        if (len > 0.8) {
          const ax = tl.x1 + Math.cos(ang) * Math.min(len * 0.65, 2.2);
          const ay = tl.y1 + Math.sin(ang) * Math.min(len * 0.65, 2.2);
          ctx.beginPath();
          ctx.moveTo(ax + Math.cos(ang) * 0.22, ay + Math.sin(ang) * 0.22);
          ctx.lineTo(ax + Math.cos(ang + 2.4) * 0.22, ay + Math.sin(ang + 2.4) * 0.22);
          ctx.moveTo(ax + Math.cos(ang) * 0.22, ay + Math.sin(ang) * 0.22);
          ctx.lineTo(ax + Math.cos(ang - 2.4) * 0.22, ay + Math.sin(ang - 2.4) * 0.22);
          ctx.lineWidth = 0.075;
          ctx.strokeStyle = targetColor;
          ctx.stroke();
        }

        // If aiming at wrong ball, draw small red X inside ghost ball
        if (!isLegal) {
          const s = R * 0.45;
          ctx.beginPath();
          ctx.moveTo(guide.ghost.x - s, guide.ghost.y - s);
          ctx.lineTo(guide.ghost.x + s, guide.ghost.y + s);
          ctx.moveTo(guide.ghost.x + s, guide.ghost.y - s);
          ctx.lineTo(guide.ghost.x - s, guide.ghost.y + s);
          ctx.lineWidth = 0.09;
          ctx.strokeStyle = '#ef4444';
          ctx.stroke();
        }
      }

      // 4. Cue ball post-impact deflection: curved Follow/Draw preview OR straight Stun tangent
      if (guide.cueSpinCurve) {
        const sc = guide.cueSpinCurve;
        const colorStart =
          sc.kind === 'follow' ? 'rgba(251, 191, 36, 0.9)' : 'rgba(244, 114, 182, 0.9)';
        const colorEnd =
          sc.kind === 'follow' ? 'rgba(251, 191, 36, 0.12)' : 'rgba(244, 114, 182, 0.12)';
        const grad = ctx.createLinearGradient(sc.x1, sc.y1, sc.x2, sc.y2);
        grad.addColorStop(0, colorStart);
        grad.addColorStop(1, colorEnd);

        ctx.beginPath();
        ctx.setLineDash([0.16, 0.12]);
        ctx.moveTo(sc.x1, sc.y1);
        ctx.quadraticCurveTo(sc.cpx, sc.cpy, sc.x2, sc.y2);
        ctx.lineWidth = 0.07;
        ctx.strokeStyle = grad;
        ctx.stroke();
        ctx.setLineDash([]);

        // End dot showing expected Follow/Draw roll direction
        ctx.beginPath();
        ctx.arc(sc.x2, sc.y2, 0.11, 0, Math.PI * 2);
        ctx.fillStyle = colorStart;
        ctx.fill();
      } else if (guide.cueDeflect) {
        const cd = guide.cueDeflect;
        const grad = ctx.createLinearGradient(cd.x1, cd.y1, cd.x2, cd.y2);
        grad.addColorStop(0, 'rgba(186, 230, 253, 0.72)');
        grad.addColorStop(1, 'rgba(186, 230, 253, 0.05)');
        ctx.beginPath();
        ctx.moveTo(cd.x1, cd.y1);
        ctx.lineTo(cd.x2, cd.y2);
        ctx.lineWidth = 0.055;
        ctx.strokeStyle = grad;
        ctx.stroke();
      }

      // 5. Cushion bounce preview line (glowing cyan when Side English shifts angle)
      if (guide.railBounce) {
        const rb = guide.railBounce;
        const grad = ctx.createLinearGradient(rb.x1, rb.y1, rb.x2, rb.y2);
        grad.addColorStop(0, rb.hasEnglish ? 'rgba(56, 189, 248, 0.85)' : 'rgba(255, 255, 255, 0.55)');
        grad.addColorStop(1, rb.hasEnglish ? 'rgba(56, 189, 248, 0.06)' : 'rgba(255, 255, 255, 0.02)');
        ctx.beginPath();
        ctx.setLineDash([0.18, 0.18]);
        ctx.moveTo(rb.x1, rb.y1);
        ctx.lineTo(rb.x2, rb.y2);
        ctx.lineWidth = rb.hasEnglish ? 0.068 : 0.055;
        ctx.strokeStyle = grad;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.restore();
    }

    _drawBalls(ctx, state) {
      const { BALL_RADIUS: R } = this.cfg;
      const maxId = this.physics.activeBallCount || 9;
      for (let id = 1; id <= maxId; id++) {
        const b = this.physics.balls.get(id);
        if (!b || b.pocketed) continue;
        this._drawSingleBall(ctx, id, b.x, b.y, R, b.rollX, b.rollY, true);
      }

      // Draw cue ball (0) last so it sits cleanly on top of any guide line
      const cue = this.physics.balls.get(0);
      if (cue && !cue.pocketed) {
        const px = state.draggingCueBall && state.dragPreviewPos ? state.dragPreviewPos.x : cue.x;
        const py = state.draggingCueBall && state.dragPreviewPos ? state.dragPreviewPos.y : cue.y;
        this._drawSingleBall(ctx, 0, px, py, R, cue.rollX, cue.rollY, true);
      }
    }

    _drawSingleBall(ctx, id, x, y, r, rollX, rollY, drawShadow) {
      const spec = this.cfg.BALL_SPECS[id];
      if (!spec) return;

      ctx.save();

      // Contact shadow on felt
      if (drawShadow) {
        ctx.beginPath();
        ctx.arc(x + r * 0.22, y + r * 0.26, r * 1.02, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.38)';
        ctx.fill();
      }

      // Clip to spherical ball boundary
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();

      if (id === 0) {
        // Cue Ball (ivory white with subtle red trainer dot that rolls)
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(x - r, y - r, r * 2, r * 2);

        const dotX = x + Math.sin(rollX) * r * 0.45;
        const dotY = y + Math.sin(rollY) * r * 0.45;
        ctx.beginPath();
        ctx.arc(dotX, dotY, r * 0.16, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(220, 38, 38, 0.72)';
        ctx.fill();
      } else if (spec.stripe) {
        // Ball 9: White sphere + official international Yellow horizontal stripe band
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(x - r, y - r, r * 2, r * 2);

        const bandOffset = Math.sin(rollY * 0.7) * r * 0.22;
        ctx.fillStyle = spec.color;
        ctx.fillRect(x - r, y - r * 0.56 + bandOffset, r * 2, r * 1.12);

        // Subtle stripe border shading
        ctx.fillStyle = 'rgba(161, 98, 7, 0.25)';
        ctx.fillRect(x - r, y - r * 0.56 + bandOffset, r * 2, r * 0.08);
        ctx.fillRect(x - r, y + r * 0.48 + bandOffset, r * 2, r * 0.08);
      } else {
        // Solid Balls 1..8
        ctx.fillStyle = spec.color;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }

      // Crisp white number medallion & ball number (counter-rotated in landscape so text stays upright)
      if (id >= 1 && id <= 15) {
        const shiftX = Math.sin(rollX * 0.6) * r * 0.18;
        const shiftY = Math.sin(rollY * 0.6) * r * 0.18;
        const nx = x + shiftX;
        const ny = y + shiftY;

        ctx.beginPath();
        ctx.arc(nx, ny, r * 0.50, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();

        ctx.save();
        ctx.translate(nx, ny);
        if (this.isLandscape) {
          ctx.rotate(-Math.PI / 2);
        }
        ctx.fillStyle = '#0f172a';
        const fontSize = id >= 10 ? r * 0.62 : r * 0.72;
        ctx.font = `800 ${fontSize}px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(id), 0, r * 0.04);
        ctx.restore();
      }

      // 3D Spherical shading overlay (depth around edges + overhead gloss)
      const shade = ctx.createRadialGradient(
        x - r * 0.34,
        y - r * 0.34,
        r * 0.08,
        x,
        y,
        r * 1.05
      );
      shade.addColorStop(0, 'rgba(255, 255, 255, 0.36)');
      shade.addColorStop(0.35, 'rgba(255, 255, 255, 0.04)');
      shade.addColorStop(0.78, 'rgba(0, 0, 0, 0.16)');
      shade.addColorStop(1, 'rgba(0, 0, 0, 0.46)');
      ctx.fillStyle = shade;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);

      // Sharp glossy specular pinpoint
      ctx.beginPath();
      ctx.ellipse(x - r * 0.32, y - r * 0.34, r * 0.22, r * 0.13, -Math.PI / 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fill();

      ctx.restore();
    }

    _drawBallInHandIndicator(ctx, state) {
      const cue = this.physics.balls.get(0);
      if (!cue || cue.pocketed) return;
      const { BALL_RADIUS: R } = this.cfg;
      const px = state.draggingCueBall && state.dragPreviewPos ? state.dragPreviewPos.x : cue.x;
      const py = state.draggingCueBall && state.dragPreviewPos ? state.dragPreviewPos.y : cue.y;
      const valid = state.draggingCueBall ? state.dragValid : true;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 6);

      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, R + 0.32 + pulse * 0.1, 0, Math.PI * 2);
      ctx.setLineDash([0.2, 0.16]);
      ctx.lineWidth = 0.09;
      ctx.strokeStyle = valid ? '#34d399' : '#f87171';
      ctx.stroke();
      ctx.setLineDash([]);

      // Subtle four-way drag arrows when cue ball can be repositioned
      const arrDist = R + 0.62;
      ctx.fillStyle = valid ? 'rgba(52, 211, 153, 0.85)' : 'rgba(248, 113, 113, 0.85)';
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        ctx.save();
        ctx.translate(px + Math.cos(a) * arrDist, py + Math.sin(a) * arrDist);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(0.18, 0);
        ctx.lineTo(-0.08, -0.13);
        ctx.lineTo(-0.08, 0.13);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    _drawCueStick(ctx, aimAngle, powerNorm, strikeFlash, overrideCuePos = null, spinX = 0) {
      const cue = this.physics.balls.get(0);
      const pos = overrideCuePos || cue;
      if (!pos || (!overrideCuePos && cue.pocketed)) return;

      const { BALL_RADIUS: R } = this.cfg;
      // Cue pulls back smoothly as power increases; snaps forward on strikeFlash
      const pullBack = strikeFlash > 0
        ? Math.max(0.05, R + 0.12 - strikeFlash * 0.25)
        : R + 0.32 + powerNorm * 3.1;
      const cueLength = 13.5;

      ctx.save();
      ctx.translate(pos.x, pos.y);
      ctx.rotate(aimAngle + Math.PI); // extend behind cue ball
      // Shift stick laterally to show exact Left/Right English tip offset on the cue ball
      if (Math.abs(spinX) > 0.02) {
        ctx.translate(0, -spinX * R * 0.62);
      }

      if (strikeFlash > 0) {
        ctx.globalAlpha = Math.min(1, strikeFlash * 1.4);
      }

      // Soft cue shadow
      ctx.save();
      ctx.translate(0.16, 0.24);
      ctx.beginPath();
      ctx.moveTo(pullBack, -0.09);
      ctx.lineTo(pullBack + cueLength, -0.22);
      ctx.lineTo(pullBack + cueLength, 0.22);
      ctx.lineTo(pullBack, 0.09);
      ctx.closePath();
      ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
      ctx.fill();
      ctx.restore();

      // Blue chalked leather tip
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(pullBack, -0.085, 0.16, 0.17);

      // White ferrule
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(pullBack + 0.16, -0.09, 0.26, 0.18);

      // Maple wooden shaft (tapered)
      const shaftEnd = pullBack + 6.4;
      const shaftGrad = ctx.createLinearGradient(0, -0.14, 0, 0.14);
      shaftGrad.addColorStop(0, '#fde68a');
      shaftGrad.addColorStop(0.5, '#f5d08a');
      shaftGrad.addColorStop(1, '#b4833e');
      ctx.beginPath();
      ctx.moveTo(pullBack + 0.42, -0.09);
      ctx.lineTo(shaftEnd, -0.145);
      ctx.lineTo(shaftEnd, 0.145);
      ctx.lineTo(pullBack + 0.42, 0.09);
      ctx.closePath();
      ctx.fillStyle = shaftGrad;
      ctx.fill();

      // Brass joint collar
      ctx.fillStyle = '#eab308';
      ctx.fillRect(shaftEnd, -0.15, 0.28, 0.30);

      // Spliced dark rosewood forearm & linen wrap butt
      const buttEnd = pullBack + cueLength;
      const buttGrad = ctx.createLinearGradient(0, -0.21, 0, 0.21);
      buttGrad.addColorStop(0, '#7c2d12');
      buttGrad.addColorStop(0.5, '#431407');
      buttGrad.addColorStop(1, '#1c0a04');
      ctx.beginPath();
      ctx.moveTo(shaftEnd + 0.28, -0.15);
      ctx.lineTo(buttEnd, -0.21);
      ctx.lineTo(buttEnd, 0.21);
      ctx.lineTo(shaftEnd + 0.28, 0.15);
      ctx.closePath();
      ctx.fillStyle = buttGrad;
      ctx.fill();

      // Grip wrap band
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(shaftEnd + 2.2, -0.18, 3.2, 0.36);

      // Rubber bumper
      ctx.fillStyle = '#18181b';
      ctx.fillRect(buttEnd, -0.20, 0.25, 0.40);

      ctx.restore();
    }

    _roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }
  }

  NineBall.TableRenderer = TableRenderer;
})(window);
