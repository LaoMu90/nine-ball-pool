/**
 * NineBall Pool — Web Audio API Procedural Sound Engine
 * Synthesizes realistic billiards clicks, cue strikes, cushion thumps, pocket drops, fouls & win jingles.
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.lastBallHitTime = 0;
      this.lastCushionTime = 0;
    }

    unlock() {
      if (!this.ctx) {
        const AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
    }

    toggleMute() {
      this.muted = !this.muted;
      return this.muted;
    }

    _ready() {
      if (this.muted) return false;
      if (!this.ctx) this.unlock();
      return Boolean(this.ctx && this.ctx.state === 'running');
    }

    /** Cue tip striking the cue ball */
    playCueStrike(powerNorm = 0.5) {
      if (!this._ready()) return;
      const now = this.ctx.currentTime;
      const p = Math.max(0.12, Math.min(1, powerNorm));

      // Crisp woody click + leather thump
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(240 + p * 260, now);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.055);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.32 * p + 0.06, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.08);

      // Short high-frequency tip snap
      this._playNoiseBurst(0.025, 1600 + p * 1200, 0.22 * p);
    }

    /** Phenolic resin ball-to-ball clack */
    playBallHit(intensity = 0.5) {
      if (!this._ready()) return;
      const now = this.ctx.currentTime;
      if (now - this.lastBallHitTime < 0.018) return;
      this.lastBallHitTime = now;

      const v = Math.max(0.06, Math.min(1, intensity));

      // Sharp resin impulse (dual resonant sine peaks around 2.3kHz & 4.1kHz)
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc1.type = 'sine';
      osc2.type = 'triangle';
      const pitchJitter = 0.94 + Math.random() * 0.12;
      osc1.frequency.setValueAtTime(2200 * pitchJitter, now);
      osc1.frequency.exponentialRampToValueAtTime(980, now + 0.032);
      osc2.frequency.setValueAtTime(4200 * pitchJitter, now);
      osc2.frequency.exponentialRampToValueAtTime(1700, now + 0.022);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.38 * v, now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.042);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(this.ctx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 0.046);
      osc2.stop(now + 0.046);
    }

    /** Rubber cushion rebound thump */
    playCushionHit(intensity = 0.4) {
      if (!this._ready()) return;
      const now = this.ctx.currentTime;
      if (now - this.lastCushionTime < 0.03) return;
      this.lastCushionTime = now;

      const v = Math.max(0.08, Math.min(1, intensity));
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145 + v * 50, now);
      osc.frequency.exponentialRampToValueAtTime(52, now + 0.08);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.28 * v, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.095);
    }

    /** Ball dropping into leather pocket */
    playPocketDrop(isCue = false) {
      if (!this._ready()) return;
      const now = this.ctx.currentTime;

      const freqs = isCue ? [220, 155, 110] : [310, 220, 175];
      freqs.forEach((f, i) => {
        const t = now + i * 0.055;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, t);
        osc.frequency.exponentialRampToValueAtTime(f * 0.65, t + 0.07);

        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.18 - i * 0.03, t + 0.005);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.085);

        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.09);
      });
    }

    /** Foul alert tone */
    playFoul() {
      if (!this._ready()) return;
      const now = this.ctx.currentTime;
      [260, 195].forEach((freq, i) => {
        const t = now + i * 0.13;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, t);

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 650;

        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.13, t + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.14);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.15);
      });
    }

    /** Victory fanfare */
    playWin() {
      if (!this._ready()) return;
      const now = this.ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
        const t = now + i * 0.09;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);

        gain.gain.setValueAtTime(0.001, t);
        gain.gain.linearRampToValueAtTime(0.16, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);

        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.36);
      });
    }

    _playNoiseBurst(duration, centerFreq, volume) {
      const bufferSize = Math.floor(this.ctx.sampleRate * duration);
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
      }

      const src = this.ctx.createBufferSource();
      src.buffer = buffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = centerFreq;
      filter.Q.value = 1.6;

      const gain = this.ctx.createGain();
      gain.gain.value = volume;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();
    }
  }

  NineBall.SoundEngine = SoundEngine;
})(window);
