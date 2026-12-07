/**
 * NineBall Pool — Mobile-First Touch & Desktop Input Controller
 * Handles:
 *  - Touch/drag aiming on canvas (smooth angular tracking + tap-to-aim)
 *  - Direct cue ball drag placement during Ball-in-Hand / Break setup
 *  - Spring-centered Fine-Tune vernier slider (+ micro-nudge buttons)
 *  - Vertical pull-down Power Bar with cancel gesture
 *  - Keyboard shortcuts for desktop testing
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class InputController {
    constructor(opts) {
      this.canvas = opts.canvas;
      this.renderer = opts.renderer;
      this.physics = opts.physics;
      this.powerTrack = opts.powerTrack;
      this.powerFill = opts.powerFill;
      this.powerThumb = opts.powerThumb;
      this.powerLabel = opts.powerLabel;
      this.fineSlider = opts.fineSlider;
      this.fineLeftBtn = opts.fineLeftBtn;
      this.fineRightBtn = opts.fineRightBtn;
      this.spinPad = opts.spinPad;
      this.callbacks = opts.callbacks;

      // Canvas drag state
      this.canvasPointerId = null;
      this.dragMode = null; // 'aim' | 'place'
      this.startClient = { x: 0, y: 0 };
      this.hasMoved = false;
      this.lastPointerWorld = null;

      // Fine-tune vernier state
      this.fineBaseAngle = null;

      // Spin pad drag state
      this.spinPointerId = null;

      // Power bar state
      this.powerPointerId = null;
      this.powerStartY = 0;
      this.powerValue = 0;
      this.powerCanceled = false;

      this._bindCanvasEvents();
      this._bindFineTuneEvents();
      this._bindPowerBarEvents();
      this._bindSpinPadEvents();
      this._bindKeyboardEvents();
    }

    _getState() {
      return this.callbacks.getControlState();
    }

    _bindCanvasEvents() {
      const el = this.canvas;

      el.addEventListener('pointerdown', (e) => {
        if (this.canvasPointerId !== null) return;
        this.callbacks.onUserInteract();

        const st = this._getState();
        if (!st.canControl || st.isMoving || st.phase === 'GAME_OVER') return;

        const wPos = this.renderer.screenToWorld(e.clientX, e.clientY);
        const cue = this.physics.balls.get(0);
        if (!cue || cue.pocketed) return;

        this.canvasPointerId = e.pointerId;
        this.startClient = { x: e.clientX, y: e.clientY };
        this.hasMoved = false;
        this.lastPointerWorld = wPos;

        try {
          el.setPointerCapture(e.pointerId);
        } catch (_) {}

        // If in Ball-in-Hand or Break placement AND touched near cue ball -> drag cue ball!
        const distToCue = Math.hypot(wPos.x - cue.x, wPos.y - cue.y);
        const touchRadius = this.physics.cfg.BALL_RADIUS * 3.8;
        const canPlace = st.phase === 'BALL_IN_HAND' || st.phase === 'BREAK_PLACE';

        if (canPlace && distToCue <= touchRadius) {
          this.dragMode = 'place';
          this.callbacks.onCuePlaceStart(wPos);
        } else {
          this.dragMode = 'aim';
        }
      });

      el.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.canvasPointerId) return;
        const st = this._getState();
        if (!st.canControl || st.isMoving) return;

        const moveDist = Math.hypot(e.clientX - this.startClient.x, e.clientY - this.startClient.y);
        if (moveDist > 6) this.hasMoved = true;

        const wPos = this.renderer.screenToWorld(e.clientX, e.clientY);
        const cue = this.physics.balls.get(0);
        if (!cue || cue.pocketed) return;

        if (this.dragMode === 'place') {
          this.callbacks.onCuePlaceMove(wPos);
          this.lastPointerWorld = wPos;
          return;
        }

        if (this.dragMode === 'aim' && this.lastPointerWorld) {
          const prevAngle = Math.atan2(this.lastPointerWorld.y - cue.y, this.lastPointerWorld.x - cue.x);
          const currAngle = Math.atan2(wPos.y - cue.y, wPos.x - cue.x);
          let delta = currAngle - prevAngle;
          // Normalize delta into [-PI, +PI]
          while (delta > Math.PI) delta -= Math.PI * 2;
          while (delta < -Math.PI) delta += Math.PI * 2;

          // Dampen wild angular jumps if dragging very close to the cue ball
          const dist = Math.hypot(wPos.x - cue.x, wPos.y - cue.y);
          const damping = dist < 1.8 ? Math.max(0.25, dist / 1.8) : 1.0;

          this.callbacks.onAimChange(st.aimAngle + delta * damping);
          this.lastPointerWorld = wPos;
        }
      });

      const endCanvasPointer = (e) => {
        if (e.pointerId !== this.canvasPointerId) return;
        const st = this._getState();

        if (this.dragMode === 'place') {
          this.callbacks.onCuePlaceEnd();
        } else if (this.dragMode === 'aim' && !this.hasMoved && st.canControl && !st.isMoving) {
          // Quick tap on table aims straight at the tapped spot!
          const wPos = this.renderer.screenToWorld(e.clientX, e.clientY);
          const cue = this.physics.balls.get(0);
          if (cue && !cue.pocketed) {
            const dist = Math.hypot(wPos.x - cue.x, wPos.y - cue.y);
            if (dist > this.physics.cfg.BALL_RADIUS * 1.2) {
              const targetAngle = Math.atan2(wPos.y - cue.y, wPos.x - cue.x);
              this.callbacks.onAimChange(targetAngle);
            }
          }
        }

        try {
          el.releasePointerCapture(e.pointerId);
        } catch (_) {}
        this.canvasPointerId = null;
        this.dragMode = null;
        this.lastPointerWorld = null;
      };

      el.addEventListener('pointerup', endCanvasPointer);
      el.addEventListener('pointercancel', endCanvasPointer);
    }

    _bindFineTuneEvents() {
      const slider = this.fineSlider;
      if (!slider) return;

      // Range -100..+100 maps to +/- 6 degrees (+/- 0.1047 rad) precision vernier
      const MAX_FINE_RAD = (6 * Math.PI) / 180;

      const startFine = () => {
        this.callbacks.onUserInteract();
        const st = this._getState();
        if (!st.canControl || st.isMoving) return;
        this.fineBaseAngle = st.aimAngle;
      };

      slider.addEventListener('pointerdown', startFine);
      slider.addEventListener('input', () => {
        const st = this._getState();
        if (!st.canControl || st.isMoving) {
          slider.value = '0';
          return;
        }
        if (this.fineBaseAngle === null) {
          this.fineBaseAngle = st.aimAngle;
        }
        const norm = parseFloat(slider.value) / 100; // -1..+1
        this.callbacks.onAimChange(this.fineBaseAngle + norm * MAX_FINE_RAD);
      });

      const releaseFine = () => {
        this.fineBaseAngle = null;
        slider.value = '0';
      };

      slider.addEventListener('pointerup', releaseFine);
      slider.addEventListener('pointercancel', releaseFine);
      slider.addEventListener('change', releaseFine);

      // Micro-nudge buttons (+/- 0.18 deg)
      const nudge = (deg) => {
        this.callbacks.onUserInteract();
        const st = this._getState();
        if (!st.canControl || st.isMoving) return;
        this.callbacks.onAimChange(st.aimAngle + (deg * Math.PI) / 180);
      };

      if (this.fineLeftBtn) {
        this.fineLeftBtn.addEventListener('click', () => nudge(-0.22));
      }
      if (this.fineRightBtn) {
        this.fineRightBtn.addEventListener('click', () => nudge(0.22));
      }
    }

    _bindPowerBarEvents() {
      const track = this.powerTrack;
      if (!track) return;

      const updatePowerVisual = (p, canceled = false) => {
        const pct = Math.round(p * 100);
        if (this.powerFill) {
          this.powerFill.style.height = `${pct}%`;
          this.powerFill.style.opacity = canceled ? '0.35' : '1';
        }
        if (this.powerThumb) {
          this.powerThumb.style.top = `${pct}%`;
          this.powerThumb.classList.toggle('bg-red-500', canceled);
          this.powerThumb.classList.toggle('bg-white', !canceled);
        }
        if (this.powerLabel) {
          this.powerLabel.textContent = canceled ? 'HỦY' : pct > 0 ? `${pct}%` : 'LỰC';
          this.powerLabel.classList.toggle('text-red-400', canceled);
        }
      };

      this.resetPowerVisual = () => {
        this.powerValue = 0;
        this.powerCanceled = false;
        updatePowerVisual(0, false);
        this.callbacks.onPowerChange(0);
      };

      track.addEventListener('pointerdown', (e) => {
        if (this.powerPointerId !== null) return;
        this.callbacks.onUserInteract();

        const st = this._getState();
        if (!st.canControl || st.isMoving || st.phase === 'GAME_OVER') return;

        this.powerPointerId = e.pointerId;
        this.powerStartY = e.clientY;
        this.powerValue = 0;
        this.powerCanceled = false;

        try {
          track.setPointerCapture(e.pointerId);
        } catch (_) {}

        this._updatePowerFromPointer(e, updatePowerVisual);
      });

      track.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.powerPointerId) return;
        this._updatePowerFromPointer(e, updatePowerVisual);
      });

      const endPower = (e) => {
        if (e.pointerId !== this.powerPointerId) return;
        try {
          track.releasePointerCapture(e.pointerId);
        } catch (_) {}

        const finalPower = this.powerValue;
        const wasCanceled = this.powerCanceled;

        this.powerPointerId = null;
        this.powerValue = 0;
        this.powerCanceled = false;
        updatePowerVisual(0, false);
        this.callbacks.onPowerChange(0);

        if (!wasCanceled && finalPower >= 0.04) {
          this.callbacks.onShoot(finalPower);
        }
      };

      track.addEventListener('pointerup', endPower);
      track.addEventListener('pointercancel', (e) => {
        if (e.pointerId !== this.powerPointerId) return;
        this.powerPointerId = null;
        this.resetPowerVisual();
      });
    }

    _updatePowerFromPointer(e, updateVisual) {
      const rect = this.powerTrack.getBoundingClientRect();
      // Pull downward smoothly from touch-start point (prevents accidental tap misfires)
      const pullSpan = Math.max(90, rect.height * 0.82);
      const dy = e.clientY - this.powerStartY;
      const clamped = Math.max(0, Math.min(1, dy / pullSpan));

      // Dragging horizontally far outside the power track safely cancels the shot
      const centerX = rect.left + rect.width / 2;
      const offX = Math.abs(e.clientX - centerX);
      const canceled = offX > 72 || clamped < 0.04;

      this.powerValue = clamped;
      this.powerCanceled = canceled;
      updateVisual(clamped, offX > 72);
      this.callbacks.onPowerChange(offX > 72 ? 0 : clamped);
    }

    _bindSpinPadEvents() {
      const pad = this.spinPad;
      if (!pad) return;

      const updateSpinFromEvent = (e) => {
        const st = this._getState();
        if (!st.canControl || st.isMoving || st.phase === 'GAME_OVER') return;

        const rect = pad.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const r = Math.max(20, rect.width / 2);

        let sx = (e.clientX - cx) / r;
        let sy = -(e.clientY - cy) / r; // Top of ball = +Y (Cule/Follow), Bottom = -Y (Trô/Draw)

        const dist = Math.hypot(sx, sy);
        if (dist < 0.09) {
          sx = 0;
          sy = 0;
        } else if (dist > 0.85) {
          sx = (sx / dist) * 0.85;
          sy = (sy / dist) * 0.85;
        }

        if (this.callbacks.onSpinChange) {
          this.callbacks.onSpinChange(
            Math.round(sx * 100) / 100,
            Math.round(sy * 100) / 100
          );
        }
      };

      pad.addEventListener('pointerdown', (e) => {
        if (this.spinPointerId !== null) return;
        this.callbacks.onUserInteract();
        const st = this._getState();
        if (!st.canControl || st.isMoving || st.phase === 'GAME_OVER') return;

        this.spinPointerId = e.pointerId;
        try {
          pad.setPointerCapture(e.pointerId);
        } catch (_) {}
        updateSpinFromEvent(e);
      });

      pad.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this.spinPointerId) return;
        updateSpinFromEvent(e);
      });

      const endSpin = (e) => {
        if (e.pointerId !== this.spinPointerId) return;
        try {
          pad.releasePointerCapture(e.pointerId);
        } catch (_) {}
        this.spinPointerId = null;
      };

      pad.addEventListener('pointerup', endSpin);
      pad.addEventListener('pointercancel', endSpin);
    }

    _bindKeyboardEvents() {
      global.addEventListener('keydown', (e) => {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
        const st = this._getState();
        if (!st.canControl || st.isMoving || st.phase === 'GAME_OVER') return;

        const step = e.shiftKey ? 0.004 : 0.025;
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
          e.preventDefault();
          this.callbacks.onAimChange(st.aimAngle - step);
        } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
          e.preventDefault();
          this.callbacks.onAimChange(st.aimAngle + step);
        } else if (e.key === ' ' && !e.repeat) {
          e.preventDefault();
          this.callbacks.onUserInteract();
          this.callbacks.onShoot(0.65);
        }
      });
    }
  }

  NineBall.InputController = InputController;
})(window);
