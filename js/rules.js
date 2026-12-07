/**
 * NineBall Pool — Official WPA 9-Ball Rules Engine
 * Enforces lowest-ball-first contact, rail-after-contact, Ball-in-Hand,
 * Golden Break, Combo 9-Ball win, 9-Ball respot on foul, and 3-consecutive-foul loss.
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class RulesEngine {
    constructor(physics) {
      this.physics = physics;
      this.resetMatch(1);
    }

    resetMatch(startingPlayer = 1) {
      this.currentPlayer = startingPlayer; // 1 (Host / P1) or 2 (Client / P2)
      this.isBreakShot = true;
      this.phase = 'BREAK_PLACE'; // 'BREAK_PLACE' | 'AIM' | 'BALL_IN_HAND' | 'SHOOTING' | 'GAME_OVER'
      this.consecutiveFouls = { 1: 0, 2: 0 };
      this.winner = null;
      this.winReason = '';
      this.lowestBallAtShotStart = 1;
      this.shotCount = 0;
      this.lastEvent = {
        type: 'info', // 'info' | 'foul' | 'warning' | 'good' | 'win'
        title: 'Lượt phá bi',
        detail: 'Đặt bi cái trong vùng phá hoặc kéo lực để phá bi số 1.',
        timestamp: Date.now(),
      };
    }

    /** Return lowest active object ball number (1..9), or null if none left */
    getLowestBallOnTable() {
      for (let id = 1; id <= 9; id++) {
        const b = this.physics.balls.get(id);
        if (b && !b.pocketed) return id;
      }
      return null;
    }

    /** Snapshot state before cue strike */
    onShotStarted() {
      this.lowestBallAtShotStart = this.getLowestBallOnTable() || 1;
      this.phase = 'SHOOTING';
      this.shotCount += 1;
    }

    /**
     * Evaluate full WPA 9-Ball rules once all balls have come to rest after a shot.
     * Mutates physics (spots 9-ball on foul, respawns scratched cue ball) and returns event summary.
     */
    evaluateShot(telemetry) {
      const shooter = this.currentPlayer;
      const opponent = shooter === 1 ? 2 : 1;
      const targetBall = this.lowestBallAtShotStart;

      const pocketed = telemetry.pocketedOrder || [];
      const cuePocketed = pocketed.includes(0);
      const ninePocketed = pocketed.includes(9);
      const objectPocketed = pocketed.filter((id) => id >= 1 && id <= 9);
      const anyObjectPocketed = objectPocketed.length > 0;
      const firstHit = telemetry.firstBallHit;
      const cushionAfterContact = Boolean(telemetry.cushionAfterFirstBall);

      // Determine all applicable foul reasons
      let foulReason = null;
      if (cuePocketed) {
        foulReason = 'Bi cái rơi xuống lỗ (Scratch)!';
      } else if (firstHit === null) {
        foulReason = `Bi cái không chạm bất kỳ bi nào (cần chạm bi số ${targetBall})!`;
      } else if (firstHit !== targetBall) {
        foulReason = `Chạm sai bi! Chạm bi ${firstHit} trước thay vì bi nhỏ nhất số ${targetBall}.`;
      } else if (!anyObjectPocketed && !cushionAfterContact) {
        foulReason = 'Không có bi nào vào lỗ hoặc chạm băng sau khi va chạm!';
      }

      const wasBreak = this.isBreakShot;
      this.isBreakShot = false;

      // ---- CASE 1: FOUL COMMITTED ----
      if (foulReason) {
        this.consecutiveFouls[shooter] += 1;
        const foulCount = this.consecutiveFouls[shooter];

        // If 9-ball was pocketed on a foul, spot it back on the foot spot
        let nineRespotted = false;
        if (ninePocketed) {
          this.physics.spotBall(9);
          nineRespotted = true;
        }

        // Check 3 Consecutive Fouls Loss
        if (foulCount >= 3) {
          this.winner = opponent;
          this.winReason = `Người chơi ${shooter} phạm 3 lỗi liên tiếp!`;
          this.phase = 'GAME_OVER';
          this.lastEvent = {
            type: 'win',
            title: `XỬ THUA 3 LỖI LIÊN TIẾP!`,
            detail: `${foulReason} Người chơi ${opponent} chiến thắng!`,
            foul: true,
            timestamp: Date.now(),
          };
          return this.lastEvent;
        }

        // Respawn cue ball safely if scratched so opponent can drag it anywhere
        if (cuePocketed) {
          const safePos = this.physics.findSafeCuePlacement(
            this.physics.cfg.HEAD_SPOT.x,
            this.physics.cfg.HEAD_SPOT.y,
            false
          );
          this.physics.placeBall(0, safePos.x, safePos.y, false);
        }

        this.currentPlayer = opponent;
        this.phase = 'BALL_IN_HAND';

        const extraWarning =
          foulCount === 2
            ? ` ⚠️ CẢNH BÁO: Người chơi ${shooter} đã phạm 2 lỗi liên tiếp!`
            : '';
        const respotNote = nineRespotted ? ' Bi số 9 được đặt lại chấm cuối bàn.' : '';

        this.lastEvent = {
          type: foulCount === 2 ? 'warning' : 'foul',
          title: `PHẠM LỖI (${foulCount}/3) — ĐẶT BI TỰ DO`,
          detail: `${foulReason}${respotNote}${extraWarning}`,
          foul: true,
          timestamp: Date.now(),
        };
        return this.lastEvent;
      }

      // ---- CASE 2: LEGAL SHOT ----
      // Reset shooter's consecutive foul streak
      this.consecutiveFouls[shooter] = 0;

      // Check 9-Ball Win (Golden Break, direct pot, or legal combo/carom)
      if (ninePocketed) {
        this.winner = shooter;
        if (wasBreak) {
          this.winReason = 'GOLDEN BREAK! Đưa bi số 9 vào lỗ ngay cú phá bi!';
        } else if (targetBall !== 9) {
          this.winReason = `Đánh cộng (Combo) hợp lệ đưa bi số 9 vào lỗ!`;
        } else {
          this.winReason = `Đưa bi số 9 vào lỗ hợp lệ!`;
        }
        this.phase = 'GAME_OVER';
        this.lastEvent = {
          type: 'win',
          title: wasBreak ? '🏆 GOLDEN BREAK!' : '🏆 CHIẾN THẮNG!',
          detail: `Người chơi ${shooter} thắng! ${this.winReason}`,
          foul: false,
          timestamp: Date.now(),
        };
        return this.lastEvent;
      }

      // Legal shot, at least one object ball pocketed -> shooter continues
      if (anyObjectPocketed) {
        this.phase = 'AIM';
        const nextLowest = this.getLowestBallOnTable();
        const ballList = objectPocketed.map((n) => `#${n}`).join(', ');
        this.lastEvent = {
          type: 'good',
          title: `Vào bi ${ballList}! Đánh tiếp`,
          detail: `Người chơi ${shooter} tiếp tục lượt. Mục tiêu tiếp theo: bi số ${nextLowest}.`,
          foul: false,
          timestamp: Date.now(),
        };
        return this.lastEvent;
      }

      // Legal shot, no ball pocketed -> turn switches to opponent
      this.currentPlayer = opponent;
      this.phase = 'AIM';
      const nextLowest = this.getLowestBallOnTable();
      this.lastEvent = {
        type: 'info',
        title: `Đổi lượt — Người chơi ${opponent}`,
        detail: `Cú đánh hợp lệ. Mục tiêu cần chạm đầu tiên: bi số ${nextLowest}.`,
        foul: false,
        timestamp: Date.now(),
      };
      return this.lastEvent;
    }

    /** Serializable state for Host -> Client sync */
    getStateSnapshot() {
      return {
        currentPlayer: this.currentPlayer,
        isBreakShot: this.isBreakShot,
        phase: this.phase,
        consecutiveFouls: { ...this.consecutiveFouls },
        winner: this.winner,
        winReason: this.winReason,
        lowestBall: this.getLowestBallOnTable(),
        lastEvent: this.lastEvent,
      };
    }

    applyStateSnapshot(s) {
      if (!s) return;
      this.currentPlayer = s.currentPlayer;
      this.isBreakShot = s.isBreakShot;
      this.phase = s.phase;
      this.consecutiveFouls = { ...s.consecutiveFouls };
      this.winner = s.winner;
      this.winReason = s.winReason || '';
      if (s.lastEvent) this.lastEvent = s.lastEvent;
    }
  }

  NineBall.RulesEngine = RulesEngine;
})(window);
