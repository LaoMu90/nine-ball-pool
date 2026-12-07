/**
 * NineBall Pool — Box2D (Planck.js) 2D Physics Engine & Raycast Aiming Predictor
 * Uses Planck.js (JavaScript port of Box2D) for continuous collision detection (CCD),
 * elastic ball-to-ball collisions, beveled cushion rebounds, and contact event telemetry.
 */
(function (global) {
  'use strict';

  const NineBall = (global.NineBall = global.NineBall || {});

  class PhysicsEngine {
    constructor() {
      this.cfg = NineBall.CONFIG;
      this.pl = global.planck || global.Planck;
      if (!this.pl) {
        throw new Error('Planck.js (Box2D) library failed to load.');
      }

      // Critical Box2D settings for accurate low-speed billiards elasticity & tight racks
      if (this.pl.Settings) {
        this.pl.Settings.velocityThreshold = 0.005;
        this.pl.Settings.linearSlop = 0.002;
        this.pl.Settings.maxTranslation = 4.0;
        this.pl.Settings.maxTranslationSquared = 16.0;
      }

      this.world = null;
      this.balls = new Map(); // id (0..15) -> ball state wrapper
      this.activeBallCount = 9; // 9 for 9-Ball mode, 15 for 15-Ball Card mode
      this.cushions = [];     // array of { id, verts: [{x,y},...], innerSegment: [p1, p2], normal }
      this.pocketAnims = [];  // active falling-ball animations
      this.shotTelemetry = this._createEmptyTelemetry();
      this.cueSpin = this._createEmptySpin();
      this.pendingBreakEnergy = null;
      this.isMoving = false;
      this.cueStrikeFlash = 0;

      this._initWorld();
    }

    _createEmptySpin() {
      return {
        rawSpinX: 0,
        rawSpinY: 0,
        topSpinX: 0,
        topSpinY: 0,
        sideSpin: 0,
        hasImpactedBall: false,
        pendingCushionNormal: null,
        pendingThrow: null,
      };
    }

    _createEmptyTelemetry() {
      return {
        firstBallHit: null,
        anyCushionHit: false,
        cushionAfterFirstBall: false,
        pocketedOrder: [],
        soundQueue: [],
      };
    }

    _initWorld() {
      const pl = this.pl;
      this.world = new pl.World({
        gravity: pl.Vec2(0, 0),
        allowSleep: false,
      });

      this._buildTableCushions();
      this._buildBalls();
      this._bindContactListeners();
    }

    /**
     * Build the 6 beveled wooden/rubber cushions as convex Box2D Polygons.
     * Vertices are ordered strictly counter-clockwise for Box2D polygon stability.
     */
    _buildTableCushions() {
      const pl = this.pl;
      const { HALF_W: hw, HALF_H: hh, CORNER_GAP: cg, SIDE_GAP: sg, PHYSICS: P } = this.cfg;
      const d = 1.25;          // cushion body depth
      const cornerFlare = 0.58; // 45-55 deg corner pocket jaw flare
      const sideFlare = 0.34;   // side pocket opening jaw flare

      const defs = [
        {
          id: 'top',
          verts: [
            { x: -hw + cg - cornerFlare, y: -hh - d },
            { x:  hw - cg + cornerFlare, y: -hh - d },
            { x:  hw - cg,               y: -hh },
            { x: -hw + cg,               y: -hh },
          ],
          inner: [{ x: -hw + cg, y: -hh }, { x: hw - cg, y: -hh }],
          normal: { x: 0, y: 1 },
        },
        {
          id: 'bottom',
          verts: [
            { x:  hw - cg + cornerFlare, y:  hh + d },
            { x: -hw + cg - cornerFlare, y:  hh + d },
            { x: -hw + cg,               y:  hh },
            { x:  hw - cg,               y:  hh },
          ],
          inner: [{ x: -hw + cg, y: hh }, { x: hw - cg, y: hh }],
          normal: { x: 0, y: -1 },
        },
        {
          id: 'leftTop',
          verts: [
            { x: -hw,     y: -sg },
            { x: -hw - d, y: -sg - sideFlare },
            { x: -hw - d, y: -hh + cg - cornerFlare },
            { x: -hw,     y: -hh + cg },
          ],
          inner: [{ x: -hw, y: -hh + cg }, { x: -hw, y: -sg }],
          normal: { x: 1, y: 0 },
        },
        {
          id: 'leftBottom',
          verts: [
            { x: -hw,     y:  hh - cg },
            { x: -hw - d, y:  hh - cg + cornerFlare },
            { x: -hw - d, y:  sg + sideFlare },
            { x: -hw,     y:  sg },
          ],
          inner: [{ x: -hw, y: sg }, { x: -hw, y: hh - cg }],
          normal: { x: 1, y: 0 },
        },
        {
          id: 'rightTop',
          verts: [
            { x:  hw,     y: -hh + cg },
            { x:  hw + d, y: -hh + cg - cornerFlare },
            { x:  hw + d, y: -sg - sideFlare },
            { x:  hw,     y: -sg },
          ],
          inner: [{ x: hw, y: -hh + cg }, { x: hw, y: -sg }],
          normal: { x: -1, y: 0 },
        },
        {
          id: 'rightBottom',
          verts: [
            { x:  hw,     y:  sg },
            { x:  hw + d, y:  sg + sideFlare },
            { x:  hw + d, y:  hh - cg + cornerFlare },
            { x:  hw,     y:  hh - cg },
          ],
          inner: [{ x: hw, y: sg }, { x: hw, y: hh - cg }],
          normal: { x: -1, y: 0 },
        },
      ];

      this.cushions = defs;

      for (const def of defs) {
        const body = this.world.createBody({
          type: 'static',
          userData: { kind: 'cushion', id: def.id, normal: def.normal },
        });
        const vecs = def.verts.map((v) => pl.Vec2(v.x, v.y));
        body.createFixture({
          shape: pl.Polygon(vecs),
          restitution: P.CUSHION_RESTITUTION,
          friction: P.CUSHION_FRICTION,
          userData: { kind: 'cushion', id: def.id, normal: def.normal },
        });
      }

      // Safety outer containment ring far outside pockets just in case
      const outer = this.world.createBody({
        type: 'static',
        userData: { kind: 'outer' },
      });
      const pad = 2.0;
      const boxPts = [
        pl.Vec2(-hw - pad, -hh - pad),
        pl.Vec2( hw + pad, -hh - pad),
        pl.Vec2( hw + pad,  hh + pad),
        pl.Vec2(-hw - pad,  hh + pad),
      ];
      outer.createFixture({
        shape: pl.Chain(boxPts, true),
        restitution: 0.2,
        friction: 0.3,
      });
    }

    _buildBalls() {
      const pl = this.pl;
      const { BALL_RADIUS: R, PHYSICS: P } = this.cfg;

      for (let id = 0; id <= 15; id++) {
        const body = this.world.createDynamicBody({
          position: pl.Vec2(0, 0),
          bullet: true, // Continuous Collision Detection prevents tunneling on hard breaks
          linearDamping: P.LINEAR_DAMPING,
          angularDamping: 1.5,
          fixedRotation: false,
          userData: { kind: 'ball', id },
        });

        body.createFixture({
          shape: pl.Circle(R),
          density: P.BALL_DENSITY,
          restitution: P.BALL_RESTITUTION,
          friction: P.BALL_FRICTION,
          userData: { kind: 'ball', id },
        });

        this.balls.set(id, {
          id,
          body,
          x: 0,
          y: 0,
          vx: 0,
          vy: 0,
          pocketed: id > 9,
          // Visual 3D rolling state (purely cosmetic, smooth 2D projection)
          rollX: 0,
          rollY: 0,
          spinAngle: 0,
        });

        if (id > 9) {
          body.setPosition(pl.Vec2(-60 - id * 2, -60));
          body.setActive(false);
        }
      }
    }

    _parkUnusedBalls(fromId, toId) {
      const pl = this.pl;
      for (let id = fromId; id <= toId; id++) {
        const b = this.balls.get(id);
        if (!b) continue;
        b.pocketed = true;
        b.vx = 0;
        b.vy = 0;
        b.body.setLinearVelocity(pl.Vec2(0, 0));
        b.body.setAngularVelocity(0);
        b.body.setPosition(pl.Vec2(-60 - id * 2, -60));
        b.body.setActive(false);
      }
    }

    _bindContactListeners() {
      this.world.on('begin-contact', (contact) => {
        const fA = contact.getFixtureA();
        const fB = contact.getFixtureB();
        if (!fA || !fB) return;

        const bA = fA.getBody();
        const bB = fB.getBody();
        const uA = bA.getUserData();
        const uB = bB.getUserData();
        if (!uA || !uB) return;

        // Ball <-> Ball collision
        if (uA.kind === 'ball' && uB.kind === 'ball') {
          const vA = bA.getLinearVelocity();
          const vB = bB.getLinearVelocity();
          const relSpeed = Math.hypot(vA.x - vB.x, vA.y - vB.y);

          // Track exact first object ball hit by cue ball (id === 0)
          if (uA.id === 0 && uB.id > 0) {
            if (this.shotTelemetry.firstBallHit === null) {
              this.shotTelemetry.firstBallHit = uB.id;
            }
            if (!this.cueSpin.hasImpactedBall) {
              this.cueSpin.hasImpactedBall = true;
              this.cueSpin.pendingThrow = { objBallId: uB.id };
            }
            if (this.pendingBreakEnergy && !this.pendingBreakEnergy.hitBallId) {
              this.pendingBreakEnergy.hitBallId = uB.id;
              this.pendingBreakEnergy.impactSpeed = relSpeed;
            }
          } else if (uB.id === 0 && uA.id > 0) {
            if (this.shotTelemetry.firstBallHit === null) {
              this.shotTelemetry.firstBallHit = uA.id;
            }
            if (!this.cueSpin.hasImpactedBall) {
              this.cueSpin.hasImpactedBall = true;
              this.cueSpin.pendingThrow = { objBallId: uA.id };
            }
            if (this.pendingBreakEnergy && !this.pendingBreakEnergy.hitBallId) {
              this.pendingBreakEnergy.hitBallId = uA.id;
              this.pendingBreakEnergy.impactSpeed = relSpeed;
            }
          }

          if (relSpeed > 0.32) {
            const intensity = Math.min(1, relSpeed / 22);
            this.shotTelemetry.soundQueue.push({ type: 'ball', intensity });
          }
          return;
        }

        // Ball <-> Cushion collision
        const isACushion = uA.kind === 'cushion' && uB.kind === 'ball';
        const isBCushion = uB.kind === 'cushion' && uA.kind === 'ball';
        if (isACushion || isBCushion) {
          const cushionData = isACushion ? uA : uB;
          const ballData = isACushion ? uB : uA;
          const ballBody = isACushion ? bB : bA;
          const v = ballBody.getLinearVelocity();
          const speed = Math.hypot(v.x, v.y);

          this.shotTelemetry.anyCushionHit = true;
          if (this.shotTelemetry.firstBallHit !== null) {
            this.shotTelemetry.cushionAfterFirstBall = true;
          }

          // Record cue ball cushion impact normal for post-step English rebound physics
          if (ballData.id === 0 && cushionData.normal) {
            this.cueSpin.pendingCushionNormal = cushionData.normal;
          }

          if (speed > 0.35) {
            const intensity = Math.min(1, speed / 20);
            this.shotTelemetry.soundQueue.push({ type: 'cushion', intensity });
          }
        }
      });
    }

    /**
     * Rack all 10 balls in official WPA 9-Ball diamond formation:
     *   - Ball 1 at front apex (foot spot, facing cue ball)
     *   - Ball 9 in exact center of diamond
     *   - Balls 2..8 randomized in the remaining 7 slots
     *   - Cue ball on head spot
     */
    setupDiamondRack() {
      const { BALL_RADIUS: R, FOOT_SPOT, HEAD_SPOT } = this.cfg;
      this.activeBallCount = 9;
      this.pocketAnims = [];
      this.shotTelemetry = this._createEmptyTelemetry();
      this.cueSpin = this._createEmptySpin();
      this.pendingBreakEnergy = null;
      this.isMoving = false;
      this._parkUnusedBalls(10, 15);

      // Shuffle balls 2..8
      const others = [2, 3, 4, 5, 6, 7, 8];
      for (let i = others.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [others[i], others[j]] = [others[j], others[i]];
      }

      // Tiny micro-gap (0.008) avoids initial Box2D overlap jitter while keeping a tight break
      const gap = 0.008;
      const d = 2 * R + gap;
      const rowDy = -Math.sqrt(3) * (R + gap * 0.5); // extending toward top foot rail (-Y)

      // 9 diamond positions (Row 0 = apex facing cue ball, Row 2 center = Ball 9)
      const slots = [
        { ballId: 1,         x: FOOT_SPOT.x,         y: FOOT_SPOT.y },                 // Row 0: Front Apex (1)
        { ballId: others[0], x: FOOT_SPOT.x - d / 2, y: FOOT_SPOT.y + rowDy },         // Row 1 L
        { ballId: others[1], x: FOOT_SPOT.x + d / 2, y: FOOT_SPOT.y + rowDy },         // Row 1 R
        { ballId: others[2], x: FOOT_SPOT.x - d,     y: FOOT_SPOT.y + rowDy * 2 },     // Row 2 L
        { ballId: 9,         x: FOOT_SPOT.x,         y: FOOT_SPOT.y + rowDy * 2 },     // Row 2 Center (9)
        { ballId: others[3], x: FOOT_SPOT.x + d,     y: FOOT_SPOT.y + rowDy * 2 },     // Row 2 R
        { ballId: others[4], x: FOOT_SPOT.x - d / 2, y: FOOT_SPOT.y + rowDy * 3 },     // Row 3 L
        { ballId: others[5], x: FOOT_SPOT.x + d / 2, y: FOOT_SPOT.y + rowDy * 3 },     // Row 3 R
        { ballId: others[6], x: FOOT_SPOT.x,         y: FOOT_SPOT.y + rowDy * 4 },     // Row 4 Back Apex
      ];

      for (const s of slots) {
        this.placeBall(s.ballId, s.x, s.y, false);
      }

      // Cue ball at head spot
      this.placeBall(0, HEAD_SPOT.x, HEAD_SPOT.y, false);
    }

    /**
     * Rack all 16 balls in standard 15-Ball 5-row triangle formation (for 2-6 player Card Pool):
     *   - Row 0..4 (1+2+3+4+5 = 15 object balls) starting at Foot Spot
     *   - Ball 8 centered in Row 2, remaining 14 balls shuffled cleanly
     *   - Cue ball at Head Spot
     */
    setupTriangleRack15() {
      const { BALL_RADIUS: R, FOOT_SPOT, HEAD_SPOT } = this.cfg;
      this.activeBallCount = 15;
      this.pocketAnims = [];
      this.shotTelemetry = this._createEmptyTelemetry();
      this.cueSpin = this._createEmptySpin();
      this.pendingBreakEnergy = null;
      this.isMoving = false;

      const others = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15];
      for (let i = others.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [others[i], others[j]] = [others[j], others[i]];
      }

      const gap = 0.008;
      const d = 2 * R + gap;
      const rowDy = -Math.sqrt(3) * (R + gap * 0.5);

      let idx = 0;
      for (let row = 0; row < 5; row++) {
        const count = row + 1;
        const y = FOOT_SPOT.y + row * rowDy;
        const startX = FOOT_SPOT.x - ((count - 1) * d) / 2;
        for (let col = 0; col < count; col++) {
          const x = startX + col * d;
          const ballId = row === 2 && col === 1 ? 8 : others[idx++];
          this.placeBall(ballId, x, y, false);
        }
      }

      this.placeBall(0, HEAD_SPOT.x, HEAD_SPOT.y, false);
    }

    placeBall(id, x, y, keepRoll = false) {
      const pl = this.pl;
      const ball = this.balls.get(id);
      if (!ball) return;

      ball.pocketed = false;
      ball.x = x;
      ball.y = y;
      ball.vx = 0;
      ball.vy = 0;
      if (!keepRoll) {
        ball.rollX = 0;
        ball.rollY = 0;
        ball.spinAngle = 0;
      }

      ball.body.setActive(true);
      ball.body.setAwake(true);
      ball.body.setPosition(pl.Vec2(x, y));
      ball.body.setLinearVelocity(pl.Vec2(0, 0));
      ball.body.setAngularVelocity(0);
    }

    /**
     * Spot a ball (used when 9-ball is pocketed on a foul) at the Foot Spot,
     * or closest non-overlapping point along the long string toward the foot rail.
     */
    spotBall(id) {
      const { FOOT_SPOT, BALL_RADIUS: R, HALF_H } = this.cfg;
      const minClearance = 2 * R + 0.04;

      let y = FOOT_SPOT.y;
      const x = FOOT_SPOT.x;
      const step = 0.08;

      const isClear = (tx, ty) => {
        for (const [otherId, b] of this.balls) {
          if (otherId === id || b.pocketed) continue;
          if (Math.hypot(b.x - tx, b.y - ty) < minClearance) return false;
        }
        return true;
      };

      // First try searching toward foot rail (-Y)
      while (y > -HALF_H + R + 0.1 && !isClear(x, y)) {
        y -= step;
      }
      // Fallback: search toward head rail (+Y)
      if (!isClear(x, y)) {
        y = FOOT_SPOT.y + step;
        while (y < HALF_H - R - 0.1 && !isClear(x, y)) {
          y += step;
        }
      }

      this.placeBall(id, x, y, false);
    }

    /**
     * Validate whether (x, y) is a legal Ball-in-Hand placement for the cue ball.
     * @param {boolean} kitchenOnly - true before the opening break shot (y >= HEAD_STRING_Y)
     */
    isValidCuePlacement(x, y, kitchenOnly = false) {
      const { HALF_W, HALF_H, BALL_RADIUS: R, HEAD_STRING_Y, POCKETS } = this.cfg;
      const margin = R + 0.04;

      if (x < -HALF_W + margin || x > HALF_W - margin) return false;
      if (y < -HALF_H + margin || y > HALF_H - margin) return false;
      if (kitchenOnly && y < HEAD_STRING_Y) return false;

      // Must not overlap pockets
      for (const p of POCKETS) {
        if (Math.hypot(x - p.x, y - p.y) < p.r + R * 0.4) return false;
      }

      // Must not overlap any active object ball
      const minDist = 2 * R + 0.04;
      for (const [id, b] of this.balls) {
        if (id === 0 || b.pocketed) continue;
        if (Math.hypot(x - b.x, y - b.y) < minDist) return false;
      }

      return true;
    }

    /** Find the nearest legal placement for cue ball (e.g. after scratch) */
    findSafeCuePlacement(prefX, prefY, kitchenOnly = false) {
      const { HALF_W, HALF_H, BALL_RADIUS: R, HEAD_STRING_Y } = this.cfg;
      const margin = R + 0.06;
      const minY = kitchenOnly ? HEAD_STRING_Y : -HALF_H + margin;
      const cx = Math.max(-HALF_W + margin, Math.min(HALF_W - margin, prefX));
      const cy = Math.max(minY, Math.min(HALF_H - margin, prefY));

      if (this.isValidCuePlacement(cx, cy, kitchenOnly)) {
        return { x: cx, y: cy };
      }

      // Spiral search around preferred point
      for (let radius = 0.2; radius <= 12; radius += 0.25) {
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
          const tx = Math.max(-HALF_W + margin, Math.min(HALF_W - margin, cx + Math.cos(a) * radius));
          const ty = Math.max(minY, Math.min(HALF_H - margin, cy + Math.sin(a) * radius));
          if (this.isValidCuePlacement(tx, ty, kitchenOnly)) {
            return { x: tx, y: ty };
          }
        }
      }
      return { x: 0, y: HEAD_STRING_Y };
    }

    /**
     * Shoot the cue ball with angle (radians), normalized power [0.04..1],
     * and cue tip strike offset (spinX in [-0.85..0.85], spinY in [-0.85..0.85]):
     *   spinY > 0 = Top Spin (Follow / Cule)
     *   spinY < 0 = Back Spin (Draw / Trô)
     *   spinX < 0 = Left English (Áp-phê trái), spinX > 0 = Right English (Áp-phê phải)
     */
    shoot(angleRad, powerNorm, spinX = 0, spinY = 0) {
      const pl = this.pl;
      const cue = this.balls.get(0);
      if (!cue || cue.pocketed) return false;

      // Clamp tip contact point within safe miscue circle (radius 0.85)
      let sx = Number(spinX) || 0;
      let sy = Number(spinY) || 0;
      const mag = Math.hypot(sx, sy);
      if (mag > 0.85) {
        sx = (sx / mag) * 0.85;
        sy = (sy / mag) * 0.85;
      }

      const p = Math.max(0.04, Math.min(1, powerNorm));
      const { MIN_SHOT_SPEED, MAX_SHOT_SPEED } = this.cfg.PHYSICS;
      // Smooth power curve: delicate touch at low power, thunderous speed at 85-100% break power
      const offCenterFactor = 1 - 0.12 * (sx * sx + sy * sy);
      const speed =
        (MIN_SHOT_SPEED + (MAX_SHOT_SPEED - MIN_SHOT_SPEED) * Math.pow(p, 1.45)) * offCenterFactor;

      const dirX = Math.cos(angleRad);
      const dirY = Math.sin(angleRad);

      this.shotTelemetry = this._createEmptyTelemetry();
      this.shotTelemetry.soundQueue.push({ type: 'cue', intensity: p });

      // Track break energy for elastic rack-cluster wave propagation on powerful breaks
      this.pendingBreakEnergy = {
        shotSpeed: speed,
        dirX,
        dirY,
        hitBallId: null,
        impactSpeed: 0,
        consumed: false,
      };

      // Initialize Cue Ball spin reservoirs
      this.cueSpin = {
        rawSpinX: sx,
        rawSpinY: sy,
        topSpinX: dirX * speed * sy * 0.94,
        topSpinY: dirY * speed * sy * 0.94,
        sideSpin: sx * Math.sqrt(speed) * 2.25,
        hasImpactedBall: false,
        pendingCushionNormal: null,
        pendingThrow: null,
      };

      cue.body.setActive(true);
      cue.body.setAwake(true);
      cue.body.setLinearVelocity(pl.Vec2(dirX * speed, dirY * speed));
      cue.vx = dirX * speed;
      cue.vy = dirY * speed;

      this.isMoving = true;
      this.cueStrikeFlash = 1.0;
      return true;
    }

    /**
     * Apply realistic Follow (Cule), Draw (Trô), Side English (Áp-phê) cushion kick,
     * subtle curve swerve, and spin-induced throw right after Box2D sub-step.
     */
    _applyCueSpinSubStep(subDt) {
      const pl = this.pl;
      const cue = this.balls.get(0);
      if (!cue || cue.pocketed) return false;

      const sp = this.cueSpin;
      const vel = cue.body.getLinearVelocity();
      let vx = vel.x;
      let vy = vel.y;
      let changed = false;
      let spinActive = false;

      // 0. Explosive deterministic rack scatter on high-power break impact
      // Compensates for Box2D sequential impulse damping across tightly racked 9-ball / 15-ball clusters
      if (this.pendingBreakEnergy && this.pendingBreakEnergy.hitBallId && !this.pendingBreakEnergy.consumed) {
        this.pendingBreakEnergy.consumed = true;
        this._applyBreakClusterScatter(this.pendingBreakEnergy);
      }

      // 1. Subtle spin-induced throw on struck object ball
      if (sp.pendingThrow) {
        const obj = this.balls.get(sp.pendingThrow.objBallId);
        if (obj && !obj.pocketed && Math.abs(sp.sideSpin) > 0.3) {
          const ov = obj.body.getLinearVelocity();
          const ospd = Math.hypot(ov.x, ov.y);
          if (ospd > 0.5) {
            // Right English throws object ball very slightly to the left (real gear-effect throw)
            const perpX = ov.y / ospd;
            const perpY = -ov.x / ospd;
            const throwMag = Math.max(-0.45, Math.min(0.45, sp.sideSpin * 0.045));
            obj.body.setLinearVelocity(pl.Vec2(ov.x + perpX * throwMag, ov.y + perpY * throwMag));
          }
        }
        sp.pendingThrow = null;
      }

      // 2. Side English (Áp-phê) cushion rebound angle kick
      if (sp.pendingCushionNormal) {
        const { x: nx, y: ny } = sp.pendingCushionNormal;
        // Tangent along cushion: Right English (sideSpin > 0) kicks along (ny, -nx)
        const tx = ny;
        const ty = -nx;
        const spd = Math.hypot(vx, vy);
        const maxKick = Math.max(1.4, spd * 0.88);
        const kick = Math.max(-maxKick, Math.min(maxKick, sp.sideSpin * 1.48));
        if (Math.abs(kick) > 0.05) {
          vx += tx * kick;
          vy += ty * kick;
          changed = true;
        }

        // Top/backspin slightly lengthens/checks rail rebound
        const topMag = Math.hypot(sp.topSpinX, sp.topSpinY);
        if (topMag > 0.4) {
          sp.topSpinX *= 0.62;
          sp.topSpinY *= 0.62;
        }
        sp.sideSpin *= 0.46;
        sp.pendingCushionNormal = null;
      }

      // 3. Follow (Cule) & Draw (Trô) cloth friction bite
      const topMag = Math.hypot(sp.topSpinX, sp.topSpinY);
      if (sp.hasImpactedBall) {
        if (topMag > 0.12) {
          const grip = Math.min(1, 10.5 * subDt);
          const dvx = sp.topSpinX * grip;
          const dvy = sp.topSpinY * grip;
          vx += dvx;
          vy += dvy;
          sp.topSpinX -= dvx;
          sp.topSpinY -= dvy;
          changed = true;
          spinActive = true;
        } else {
          sp.topSpinX = 0;
          sp.topSpinY = 0;
        }
      } else {
        // Before contacting an object ball:
        //  - Backspin/topspin slowly bleeds into felt sliding friction
        //  - Subtle lateral curve (swerve) when shooting with strong side English
        if (topMag > 0.05) {
          const decay = Math.exp(-0.48 * subDt);
          sp.topSpinX *= decay;
          sp.topSpinY *= decay;
        }
        const spd = Math.hypot(vx, vy);
        if (spd > 0.4 && Math.abs(sp.sideSpin) > 0.25) {
          // Right-of-travel perpendicular vector = (-vy/spd, vx/spd)
          const rx = -vy / spd;
          const ry = vx / spd;
          const swerve = sp.sideSpin * (0.22 + Math.abs(sp.rawSpinY) * 0.42) * subDt;
          vx += rx * swerve;
          vy += ry * swerve;
          changed = true;
        }
      }

      // Natural decay of side English over time
      sp.sideSpin *= Math.exp(-0.38 * subDt);
      if (Math.abs(sp.sideSpin) < 0.05) sp.sideSpin = 0;

      if (changed) {
        cue.body.setLinearVelocity(pl.Vec2(vx, vy));
        cue.vx = vx;
        cue.vy = vy;
      }

      // Enhance cosmetic cue ball trainer-dot spin so follow/draw/English is visible!
      if (Math.abs(sp.sideSpin) > 0.1 || topMag > 0.2) {
        cue.rollX += (sp.topSpinX * 0.45 + sp.sideSpin * 0.7) * subDt;
        cue.rollY += (sp.topSpinY * 0.45) * subDt;
      }

      return spinActive;
    }

    /**
     * Propagate realistic radial & forward elastic shockwave through tightly racked clusters (>= 4 balls)
     * on powerful break shots so 9-ball diamonds and 15-ball triangles explode cleanly across the table.
     * Fully deterministic (no Math.random) so Host & Client stay in lockstep on 3G/4G.
     */
    _applyBreakClusterScatter(brk) {
      if (brk.impactSpeed < 18) return;
      const hitBall = this.balls.get(brk.hitBallId);
      if (!hitBall || hitBall.pocketed) return;

      const pl = this.pl;
      const { BALL_RADIUS: R } = this.cfg;
      const neighborDist = R * 2.65;

      // BFS to detect tightly clustered rack around impacted ball
      const cluster = [];
      const visited = new Set([hitBall.id]);
      const queue = [hitBall];
      while (queue.length > 0) {
        const cur = queue.shift();
        cluster.push(cur);
        for (let id = 1; id <= this.activeBallCount; id++) {
          if (visited.has(id)) continue;
          const nb = this.balls.get(id);
          if (!nb || nb.pocketed) continue;
          if (Math.hypot(nb.x - cur.x, nb.y - cur.y) <= neighborDist) {
            visited.add(id);
            queue.push(nb);
          }
        }
      }

      // Only apply on genuine rack/cluster breaks (4+ clustered object balls)
      if (cluster.length < 4) return;

      // Compute cluster centroid & max radius
      let cx = 0;
      let cy = 0;
      for (const b of cluster) {
        cx += b.x;
        cy += b.y;
      }
      cx /= cluster.length;
      cy /= cluster.length;

      let maxDist = 0.01;
      for (const b of cluster) {
        const d = Math.hypot(b.x - cx, b.y - cy);
        if (d > maxDist) maxDist = d;
      }

      const k = Math.min(1.45, (brk.impactSpeed - 14) / 26);
      const perpX = -brk.dirY;
      const perpY = brk.dirX;

      for (const b of cluster) {
        const dx = b.x - cx;
        const dy = b.y - cy;
        const dist = Math.hypot(dx, dy);
        const relDist = dist / maxDist;

        let nx;
        let ny;
        if (dist > 0.06) {
          nx = dx / dist;
          ny = dy / dist;
        } else {
          // Center ball (e.g. 9-ball or 8-ball): subtle deterministic kick outward
          const sign = b.id % 2 === 0 ? 1 : -1;
          nx = brk.dirX * 0.72 + perpX * sign * 0.69;
          ny = brk.dirY * 0.72 + perpY * sign * 0.69;
        }

        // Outer wing balls & back-row balls scatter sharply outward into cushions & open table
        const radialBoost = (6.8 + 12.8 * relDist) * k;
        const lateralChaos = ((b.id % 3) - 1) * 2.4 * k;
        const forwardBoost = (4.2 + (1 - relDist) * 4.5) * k;

        const curV = b.body.getLinearVelocity();
        const nvx = curV.x + nx * radialBoost + brk.dirX * forwardBoost + perpX * lateralChaos;
        const nvy = curV.y + ny * radialBoost + brk.dirY * forwardBoost + perpY * lateralChaos;
        b.body.setLinearVelocity(pl.Vec2(nvx, nvy));
        b.vx = nvx;
        b.vy = nvy;
      }

      this.shotTelemetry.soundQueue.push({ type: 'ball', intensity: 1.0 });
    }

    /**
     * Advance Box2D simulation by one fixed frame (1/60s), split into 4 sub-steps (240Hz).
     * Returns { stillMoving, soundEvents }.
     */
    stepFrame() {
      const pl = this.pl;
      const { FIXED_DT, SUB_STEPS, VELOCITY_ITERS, POSITION_ITERS, COULOMB_DECEL, STOP_SPEED } =
        this.cfg.PHYSICS;
      const { POCKETS, HALF_W, HALF_H, BALL_RADIUS: R } = this.cfg;
      const subDt = FIXED_DT / SUB_STEPS;

      if (this.cueStrikeFlash > 0) {
        this.cueStrikeFlash = Math.max(0, this.cueStrikeFlash - FIXED_DT * 5);
      }

      // Advance pocket fall-in visual animations
      for (let i = this.pocketAnims.length - 1; i >= 0; i--) {
        const anim = this.pocketAnims[i];
        anim.progress += FIXED_DT / 0.28;
        if (anim.progress >= 1) {
          this.pocketAnims.splice(i, 1);
        }
      }

      if (!this.isMoving) {
        return { stillMoving: false, soundEvents: this.drainSoundQueue() };
      }

      let anyMoving = false;

      for (let s = 0; s < SUB_STEPS; s++) {
        this.world.step(subDt, VELOCITY_ITERS, POSITION_ITERS);
        const spinStillBiting = this._applyCueSpinSubStep(subDt);

        anyMoving = spinStillBiting;
        for (const [, ball] of this.balls) {
          if (ball.pocketed) continue;

          const pos = ball.body.getPosition();
          const vel = ball.body.getLinearVelocity();

          // Pocket lip slope suction & pocket drop capture
          let capturedPocket = null;
          for (const pocket of POCKETS) {
            const dx = pocket.x - pos.x;
            const dy = pocket.y - pos.y;
            const dist = Math.hypot(dx, dy);

            if (dist < pocket.r * 0.94) {
              capturedPocket = pocket;
              break;
            }
            // Subtle slate curve pull when ball overhangs pocket lip
            if (dist < pocket.r * 1.18 && dist > 0.001) {
              const pull = 18.0 * subDt;
              vel.x += (dx / dist) * pull;
              vel.y += (dy / dist) * pull;
            }
          }

          // Fallback safety capture if fast ball shoots cleanly past rail opening into pocket
          if (!capturedPocket && (Math.abs(pos.x) > HALF_W + 0.12 || Math.abs(pos.y) > HALF_H + 0.12)) {
            let bestP = POCKETS[0];
            let bestD = Infinity;
            for (const p of POCKETS) {
              const d = Math.hypot(pos.x - p.x, pos.y - p.y);
              if (d < bestD) {
                bestD = d;
                bestP = p;
              }
            }
            capturedPocket = bestP;
          }

          if (capturedPocket) {
            this._pocketBall(ball, capturedPocket);
            continue;
          }

          // Smooth Coulomb felt rolling friction
          const speed = Math.hypot(vel.x, vel.y);
          if (speed > 0) {
            // Keep cue ball alive during split-second pause right before Draw/Follow kicks in
            const cueHasSpinReserve =
              ball.id === 0 &&
              this.cueSpin.hasImpactedBall &&
              Math.hypot(this.cueSpin.topSpinX, this.cueSpin.topSpinY) > 0.15;

            // Slightly higher friction at very low speeds for realistic felt settle
            const lowSpeedBoost = speed < 1.2 ? 1.35 : 1.0;
            const newSpeed = speed - COULOMB_DECEL * lowSpeedBoost * subDt;
            if (newSpeed <= STOP_SPEED && !cueHasSpinReserve) {
              ball.body.setLinearVelocity(pl.Vec2(0, 0));
              ball.body.setAngularVelocity(0);
              ball.vx = 0;
              ball.vy = 0;
            } else {
              const ratio = newSpeed / speed;
              const nvx = vel.x * ratio;
              const nvy = vel.y * ratio;
              ball.body.setLinearVelocity(pl.Vec2(nvx, nvy));
              ball.vx = nvx;
              ball.vy = nvy;
              anyMoving = true;

              // Update cosmetic 3D roll offset
              ball.rollX += (nvx * subDt) / R;
              ball.rollY += (nvy * subDt) / R;
              ball.spinAngle = Math.atan2(nvy, nvx);
            }
          } else {
            ball.vx = 0;
            ball.vy = 0;
          }

          ball.x = pos.x;
          ball.y = pos.y;
        }
      }

      this.isMoving = anyMoving;
      return {
        stillMoving: anyMoving,
        soundEvents: this.drainSoundQueue(),
      };
    }

    _pocketBall(ball, pocket) {
      const pl = this.pl;
      ball.pocketed = true;
      ball.vx = 0;
      ball.vy = 0;

      // Record animation from current point into pocket center
      this.pocketAnims.push({
        id: ball.id,
        startX: ball.x,
        startY: ball.y,
        pocketX: pocket.x,
        pocketY: pocket.y,
        progress: 0,
      });

      // Park and deactivate Box2D body
      ball.body.setLinearVelocity(pl.Vec2(0, 0));
      ball.body.setAngularVelocity(0);
      ball.body.setPosition(pl.Vec2(-50 - ball.id * 2, -50));
      ball.body.setActive(false);

      this.shotTelemetry.pocketedOrder.push(ball.id);
      this.shotTelemetry.soundQueue.push({ type: 'pocket', isCue: ball.id === 0 });
    }

    drainSoundQueue() {
      const events = this.shotTelemetry.soundQueue.slice();
      this.shotTelemetry.soundQueue.length = 0;
      return events;
    }

    /** Return compact serializable array of all active balls (10 for 9-ball, 16 for 15-ball) */
    getBallsSnapshot() {
      const out = [];
      for (let id = 0; id <= this.activeBallCount; id++) {
        const b = this.balls.get(id);
        out.push({
          id: b.id,
          x: Math.round(b.x * 1000) / 1000,
          y: Math.round(b.y * 1000) / 1000,
          vx: Math.round(b.vx * 100) / 100,
          vy: Math.round(b.vy * 100) / 100,
          pocketed: b.pocketed,
          rollX: Math.round(b.rollX * 100) / 100,
          rollY: Math.round(b.rollY * 100) / 100,
        });
      }
      return out;
    }

    /** Apply authoritative snapshot on Client (for smooth rendering without running local Box2D) */
    applyBallsSnapshot(snapshot) {
      if (!Array.isArray(snapshot)) return;
      if (snapshot.length === 10 || snapshot.length === 16) {
        this.activeBallCount = snapshot.length - 1;
        if (this.activeBallCount === 9) {
          this._parkUnusedBalls(10, 15);
        }
      }
      for (const s of snapshot) {
        const b = this.balls.get(s.id);
        if (!b) continue;
        // Detect fresh pocketing for client-side drop animation
        if (!b.pocketed && s.pocketed) {
          let bestP = this.cfg.POCKETS[0];
          let bestD = Infinity;
          for (const p of this.cfg.POCKETS) {
            const d = Math.hypot(b.x - p.x, b.y - p.y);
            if (d < bestD) {
              bestD = d;
              bestP = p;
            }
          }
          this.pocketAnims.push({
            id: b.id,
            startX: b.x,
            startY: b.y,
            pocketX: bestP.x,
            pocketY: bestP.y,
            progress: 0,
          });
        }
        b.x = s.x;
        b.y = s.y;
        b.vx = s.vx || 0;
        b.vy = s.vy || 0;
        b.pocketed = Boolean(s.pocketed);
        if (typeof s.rollX === 'number') b.rollX = s.rollX;
        if (typeof s.rollY === 'number') b.rollY = s.rollY;
      }
    }

    /**
     * Authoritatively synchronize BOTH visual state AND Box2D bodies to a settled snapshot.
     * Used in Firebase 3G/4G mode so Client's local 60fps Box2D playback stays 100% locked to Host.
     */
    syncBodiesToSnapshot(snapshot) {
      if (!Array.isArray(snapshot)) return;
      const pl = this.pl;
      this.isMoving = false;
      this.cueSpin = this._createEmptySpin();

      if (snapshot.length === 10 || snapshot.length === 16) {
        this.activeBallCount = snapshot.length - 1;
        if (this.activeBallCount === 9) {
          this._parkUnusedBalls(10, 15);
        }
      }

      for (const s of snapshot) {
        const b = this.balls.get(s.id);
        if (!b) continue;

        if (s.pocketed) {
          b.pocketed = true;
          b.vx = 0;
          b.vy = 0;
          b.body.setLinearVelocity(pl.Vec2(0, 0));
          b.body.setAngularVelocity(0);
          b.body.setPosition(pl.Vec2(-50 - b.id * 2, -50));
          b.body.setActive(false);
        } else {
          b.pocketed = false;
          b.x = s.x;
          b.y = s.y;
          b.vx = 0;
          b.vy = 0;
          if (typeof s.rollX === 'number') b.rollX = s.rollX;
          if (typeof s.rollY === 'number') b.rollY = s.rollY;

          b.body.setActive(true);
          b.body.setAwake(false);
          b.body.setPosition(pl.Vec2(s.x, s.y));
          b.body.setLinearVelocity(pl.Vec2(0, 0));
          b.body.setAngularVelocity(0);
        }
      }
    }

    /** Advance pocket animations on Client independently */
    stepClientVisuals(dt) {
      for (let i = this.pocketAnims.length - 1; i >= 0; i--) {
        this.pocketAnims[i].progress += dt / 0.28;
        if (this.pocketAnims[i].progress >= 1) {
          this.pocketAnims.splice(i, 1);
        }
      }
      if (this.cueStrikeFlash > 0) {
        this.cueStrikeFlash = Math.max(0, this.cueStrikeFlash - dt * 5);
      }
    }

    /**
     * Exact analytical swept-circle raycast for aiming line:
     * Returns cue path, ghost ball center, target ball deflection line,
     * spin-adjusted cue ball deflection curve (Follow / Draw / Stun),
     * and English-adjusted cushion bounce preview.
     */
    computeAimGuide(angleRad, lowestBallId, spinX = 0, spinY = 0) {
      const cue = this.balls.get(0);
      if (!cue || cue.pocketed) return null;

      const { BALL_RADIUS: R, HALF_W: hw, HALF_H: hh } = this.cfg;
      const cx = cue.x;
      const cy = cue.y;
      const dx = Math.cos(angleRad);
      const dy = Math.sin(angleRad);

      // 1. Ray vs all active object balls (swept sphere radius = 2 * R)
      const hitRadius = 2 * R;
      const hitRadiusSq = hitRadius * hitRadius;
      let bestBallT = Infinity;
      let hitBall = null;

      for (const [id, b] of this.balls) {
        if (id === 0 || b.pocketed) continue;
        const fx = b.x - cx;
        const fy = b.y - cy;
        const proj = fx * dx + fy * dy;
        if (proj <= 0) continue;

        const perpSq = fx * fx + fy * fy - proj * proj;
        if (perpSq >= hitRadiusSq) continue;

        const thc = Math.sqrt(hitRadiusSq - perpSq);
        const t = proj - thc;
        if (t > 0.001 && t < bestBallT) {
          bestBallT = t;
          hitBall = b;
        }
      }

      // 2. Ray vs inner table bounds (inset by R)
      const minX = -hw + R;
      const maxX =  hw - R;
      const minY = -hh + R;
      const maxY =  hh - R;

      let bestWallT = Infinity;
      let wallNormal = { x: 0, y: 0 };

      if (Math.abs(dx) > 1e-6) {
        const tx = dx > 0 ? (maxX - cx) / dx : (minX - cx) / dx;
        if (tx > 0.001 && tx < bestWallT) {
          bestWallT = tx;
          wallNormal = { x: dx > 0 ? -1 : 1, y: 0 };
        }
      }
      if (Math.abs(dy) > 1e-6) {
        const ty = dy > 0 ? (maxY - cy) / dy : (minY - cy) / dy;
        if (ty > 0.001 && ty < bestWallT) {
          bestWallT = ty;
          wallNormal = { x: 0, y: dy > 0 ? -1 : 1 };
        }
      }

      // Case A: First contact is an Object Ball
      if (hitBall && bestBallT < bestWallT) {
        const gx = cx + dx * bestBallT;
        const gy = cy + dy * bestBallT;

        // Object ball travel direction (center-to-center line)
        const ox = hitBall.x - gx;
        const oy = hitBall.y - gy;
        const olen = Math.hypot(ox, oy) || 1;
        const odx = ox / olen;
        const ody = oy / olen;

        // Compute how far target line travels (clamped to cushion or 7.5 units for readability)
        const targetDist = Math.min(7.5, this._rayDistToBounds(hitBall.x, hitBall.y, odx, ody, R));

        // Cue ball stun-shot tangent vector + Follow/Draw spin curve preview
        const dot = dx * odx + dy * ody; // cos(cutAngle)
        const tdx = dx - dot * odx;
        const tdy = dy - dot * ody;
        const tlen = Math.hypot(tdx, tdy); // sin(cutAngle)

        let cueDeflect = null;
        let cueSpinCurve = null;

        if (Math.abs(spinY) > 0.06) {
          // Curved preview: starts along tangent (tdx, tdy) then bends along shot dir * spinY
          const startScale = 1.8;
          const spinScale = 2.9 * spinY;
          const cpX = gx + tdx * startScale;
          const cpY = gy + tdy * startScale;
          let endX = gx + tdx * (startScale * 1.35) + dx * spinScale;
          let endY = gy + tdy * (startScale * 1.35) + dy * spinScale;

          // Keep preview cleanly inside inner felt bounds
          endX = Math.max(minX, Math.min(maxX, endX));
          endY = Math.max(minY, Math.min(maxY, endY));

          cueSpinCurve = {
            x1: gx,
            y1: gy,
            cpx: Math.max(minX, Math.min(maxX, cpX)),
            cpy: Math.max(minY, Math.min(maxY, cpY)),
            x2: endX,
            y2: endY,
            kind: spinY > 0 ? 'follow' : 'draw',
          };
        } else if (tlen > 0.06) {
          const ndx = tdx / tlen;
          const ndy = tdy / tlen;
          const deflectLen = Math.min(3.6 * tlen + 0.6, this._rayDistToBounds(gx, gy, ndx, ndy, R));
          cueDeflect = {
            x1: gx,
            y1: gy,
            x2: gx + ndx * deflectLen,
            y2: gy + ndy * deflectLen,
          };
        }

        return {
          hitType: 'ball',
          cueStart: { x: cx, y: cy },
          ghost: { x: gx, y: gy },
          targetBallId: hitBall.id,
          isLegalTarget: lowestBallId === null || hitBall.id === lowestBallId,
          targetLine: {
            x1: hitBall.x,
            y1: hitBall.y,
            x2: hitBall.x + odx * targetDist,
            y2: hitBall.y + ody * targetDist,
          },
          cueDeflect,
          cueSpinCurve,
          railBounce: null,
        };
      }

      // Case B: First contact is a Cushion (show English-adjusted reflection bounce line!)
      const gx = cx + dx * bestWallT;
      const gy = cy + dy * bestWallT;
      const dotN = dx * wallNormal.x + dy * wallNormal.y;
      let rx = dx - 2 * dotN * wallNormal.x;
      let ry = dy - 2 * dotN * wallNormal.y;

      // Apply Side English shift along cushion tangent T = (ny, -nx)
      if (Math.abs(spinX) > 0.04) {
        const tx = wallNormal.y;
        const ty = -wallNormal.x;
        const englishShift = spinX * 0.58;
        rx += tx * englishShift;
        ry += ty * englishShift;
        const rlen = Math.hypot(rx, ry) || 1;
        rx /= rlen;
        ry /= rlen;
      }

      const bounceLen = Math.min(5.2, this._rayDistToBounds(gx, gy, rx, ry, R));

      return {
        hitType: 'cushion',
        cueStart: { x: cx, y: cy },
        ghost: { x: gx, y: gy },
        targetBallId: null,
        isLegalTarget: true,
        targetLine: null,
        cueDeflect: null,
        cueSpinCurve: null,
        railBounce: {
          x1: gx,
          y1: gy,
          x2: gx + rx * bounceLen,
          y2: gy + ry * bounceLen,
          hasEnglish: Math.abs(spinX) > 0.06,
        },
      };
    }

    _rayDistToBounds(x, y, dx, dy, inset) {
      const { HALF_W: hw, HALF_H: hh } = this.cfg;
      let t = 25;
      if (Math.abs(dx) > 1e-6) {
        const tx = dx > 0 ? (hw - inset - x) / dx : (-hw + inset - x) / dx;
        if (tx > 0 && tx < t) t = tx;
      }
      if (Math.abs(dy) > 1e-6) {
        const ty = dy > 0 ? (hh - inset - y) / dy : (-hh + inset - y) / dy;
        if (ty > 0 && ty < t) t = ty;
      }
      return Math.max(0, t);
    }
  }

  NineBall.PhysicsEngine = PhysicsEngine;
})(window);
