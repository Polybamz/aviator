import React, { useEffect, useRef } from 'react';
import { getMultiplierAtTime } from '../lib/provably-fair.ts';
import { sound } from '../lib/sound.ts';
import type { RoundDoc } from '../types/game.ts';

/** Distance from the jet's center to its engine nozzle, in jet units (nose points to +x). */
const JET_NOZZLE_X = -41;

/**
 * Modern side-profile jet, nose pointing to +x, centered on (0, 0), ~84 units long.
 * Drawn from simple layered shapes so it stays crisp at any scale.
 */
function drawJet(ctx: CanvasRenderingContext2D, t: number) {
  // --- Afterburner flame (additive glow behind the nozzle) ---
  const flicker = 0.85 + Math.sin(t * 47) * 0.08 + Math.sin(t * 29) * 0.07;
  const flameLen = 30 * flicker;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const outer = ctx.createLinearGradient(JET_NOZZLE_X, 0, JET_NOZZLE_X - flameLen, 0);
  outer.addColorStop(0, 'rgba(251, 146, 60, 0.95)');
  outer.addColorStop(0.45, 'rgba(239, 68, 68, 0.55)');
  outer.addColorStop(1, 'rgba(239, 68, 68, 0)');
  ctx.fillStyle = outer;
  ctx.beginPath();
  ctx.moveTo(JET_NOZZLE_X, -4.5);
  ctx.quadraticCurveTo(JET_NOZZLE_X - flameLen * 0.55, -5, JET_NOZZLE_X - flameLen, 0);
  ctx.quadraticCurveTo(JET_NOZZLE_X - flameLen * 0.55, 5, JET_NOZZLE_X, 4.5);
  ctx.closePath();
  ctx.fill();
  const core = ctx.createLinearGradient(JET_NOZZLE_X, 0, JET_NOZZLE_X - flameLen * 0.55, 0);
  core.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  core.addColorStop(0.4, 'rgba(165, 243, 252, 0.7)');
  core.addColorStop(1, 'rgba(165, 243, 252, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.moveTo(JET_NOZZLE_X, -2.4);
  ctx.quadraticCurveTo(JET_NOZZLE_X - flameLen * 0.3, -2.4, JET_NOZZLE_X - flameLen * 0.55, 0);
  ctx.quadraticCurveTo(JET_NOZZLE_X - flameLen * 0.3, 2.4, JET_NOZZLE_X, 2.4);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // --- Far wing (behind the fuselage, darker) ---
  ctx.fillStyle = '#7f1d1d';
  ctx.beginPath();
  ctx.moveTo(6, -3);
  ctx.lineTo(-14, -15);
  ctx.lineTo(-20, -15);
  ctx.lineTo(-12, -4);
  ctx.closePath();
  ctx.fill();

  // --- Vertical tail fin ---
  const finGrad = ctx.createLinearGradient(0, -26, 0, -6);
  finGrad.addColorStop(0, '#991b1b');
  finGrad.addColorStop(1, '#dc2626');
  ctx.fillStyle = finGrad;
  ctx.beginPath();
  ctx.moveTo(-20, -6.5);
  ctx.lineTo(-35, -25);
  ctx.lineTo(-42, -25);
  ctx.lineTo(-38, -5);
  ctx.closePath();
  ctx.fill();
  // Fin accent
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.beginPath();
  ctx.moveTo(-33.5, -22);
  ctx.lineTo(-37, -22);
  ctx.lineTo(-34, -17);
  ctx.lineTo(-30.5, -17);
  ctx.closePath();
  ctx.fill();

  // --- Fuselage ---
  const bodyGrad = ctx.createLinearGradient(0, -9, 0, 8);
  bodyGrad.addColorStop(0, '#fca5a5');
  bodyGrad.addColorStop(0.25, '#ef4444');
  bodyGrad.addColorStop(0.7, '#b91c1c');
  bodyGrad.addColorStop(1, '#7f1d1d');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(44, 1.5); // nose tip
  ctx.quadraticCurveTo(36, -6.5, 20, -7.5);
  ctx.lineTo(-24, -7);
  ctx.quadraticCurveTo(-34, -6.5, -40, -4.5); // tail cone top
  ctx.lineTo(-40, 4.5); // nozzle face
  ctx.quadraticCurveTo(-32, 7, -22, 7);
  ctx.lineTo(16, 7);
  ctx.quadraticCurveTo(36, 6.5, 44, 1.5);
  ctx.closePath();
  ctx.fill();

  // Specular highlight along the spine
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(30, -5.2);
  ctx.quadraticCurveTo(10, -6.4, -26, -5.6);
  ctx.stroke();

  // White livery stripe
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(38, 2.2);
  ctx.lineTo(-36, 1.2);
  ctx.stroke();

  // Engine nozzle
  const nozGrad = ctx.createLinearGradient(-44, 0, -38, 0);
  nozGrad.addColorStop(0, '#18181b');
  nozGrad.addColorStop(1, '#52525b');
  ctx.fillStyle = nozGrad;
  ctx.beginPath();
  ctx.roundRect(-43.5, -4.8, 5, 9.6, 1.5);
  ctx.fill();

  // --- Cockpit canopy (tinted glass with reflection) ---
  const glass = ctx.createLinearGradient(0, -15, 0, -6);
  glass.addColorStop(0, '#a5f3fc');
  glass.addColorStop(0.5, '#0891b2');
  glass.addColorStop(1, '#0c1a2b');
  ctx.fillStyle = glass;
  ctx.beginPath();
  ctx.moveTo(29, -6);
  ctx.quadraticCurveTo(16, -17, 0, -7.2);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(22, -9.5);
  ctx.quadraticCurveTo(16, -12.8, 9, -11);
  ctx.stroke();

  // --- Near wing (in front of the fuselage) ---
  const wingGrad = ctx.createLinearGradient(0, 2, 0, 19);
  wingGrad.addColorStop(0, '#ef4444');
  wingGrad.addColorStop(1, '#991b1b');
  ctx.fillStyle = wingGrad;
  ctx.beginPath();
  ctx.moveTo(10, 3);
  ctx.lineTo(-17, 18.5);
  ctx.lineTo(-25, 18.5);
  ctx.lineTo(-15, 3.5);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(10, 3);
  ctx.lineTo(-17, 18.5);
  ctx.stroke();

  // Horizontal stabilizer
  ctx.fillStyle = '#b91c1c';
  ctx.beginPath();
  ctx.moveTo(-27, 2.5);
  ctx.lineTo(-38, 10);
  ctx.lineTo(-43, 10);
  ctx.lineTo(-38, 2.5);
  ctx.closePath();
  ctx.fill();

  // --- Navigation lights (blinking) ---
  const blinkOn = Math.floor(t * 1.6) % 2 === 0;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  if (blinkOn) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(-41.5, -25, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(74, 222, 128, 0.95)';
  ctx.shadowColor = '#4ade80';
  ctx.shadowBlur = 8;
  ctx.beginPath();
  ctx.arc(-23.5, 18.5, 1.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

interface FlightCanvasProps {
  currentRound: RoundDoc | null;
  serverTimeOffset: number; // serverTime - localClientTime
  onMultiplierTick?: (currentMultiplier: number) => void;
}

export const FlightCanvas: React.FC<FlightCanvasProps> = ({
  currentRound,
  serverTimeOffset,
  onMultiplierTick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const lastStateRef = useRef<string>('');
  const lastMultiplierRef = useRef<number>(1.0);

  // Keep the latest props in refs so the animation loop runs once and is not torn down
  // and rebuilt on every poll (which reset the star field and exhaust particles).
  const roundRef = useRef<RoundDoc | null>(currentRound);
  const offsetRef = useRef<number>(serverTimeOffset);
  const onTickRef = useRef<typeof onMultiplierTick>(onMultiplierTick);
  roundRef.current = currentRound;
  offsetRef.current = serverTimeOffset;
  onTickRef.current = onMultiplierTick;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Handle high DPI
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      ctx.scale(dpr, dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    // Particle system for speed stars & exhaust
    const stars: { x: number; y: number; speed: number; size: number }[] = [];
    for (let i = 0; i < 45; i++) {
      stars.push({
        x: Math.random() * 800,
        y: Math.random() * 450,
        speed: 1 + Math.random() * 3,
        size: 1 + Math.random() * 2,
      });
    }

    const exhaustParticles: { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; color: string }[] = [];

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;

      const currentRound = roundRef.current;
      const onMultiplierTick = onTickRef.current;
      // Current estimated server time
      const estimatedServerNow = Date.now() + offsetRef.current;

      ctx.clearRect(0, 0, width, height);

      // Deep dark cockpit / radar grid background
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#0a0d14');
      bgGrad.addColorStop(1, '#05070a');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Subtle atmospheric grid lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.lineWidth = 1;
      const gridSize = 40;
      for (let x = 0; x < width; x += gridSize) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let y = 0; y < height; y += gridSize) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Draw subtle horizon speed stars
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      stars.forEach(s => {
        ctx.fillRect(s.x, s.y, s.size, s.size);
        const speedMultiplier = currentRound?.status === 'flying' ? 3.5 : 0.5;
        s.x -= s.speed * speedMultiplier;
        if (s.x < 0) {
          s.x = width;
          s.y = Math.random() * height;
        }
      });

      if (!currentRound) {
        animFrameRef.current = requestAnimationFrame(render);
        return;
      }

      // Take-off time is public, so switch from countdown to flight locally without waiting
      // for the next poll. The crash itself is only known once the server reports it.
      const status =
        currentRound.status === 'betting' && estimatedServerNow >= currentRound.startTime
          ? 'flying'
          : currentRound.status;

      // Detect state transitions for sound
      if (lastStateRef.current !== status) {
        if (status === 'betting') {
          sound.playTick();
        } else if (status === 'flying') {
          sound.playTakeoff();
        } else if (status === 'crashed') {
          sound.playCrash();
        }
        lastStateRef.current = status;
      }

      if (status === 'betting') {
        sound.stopEngineSound();
        const totalDuration = currentRound.bettingClosesAt - currentRound.bettingOpensAt;
        const remaining = Math.max(0, currentRound.bettingClosesAt - estimatedServerNow);
        const progress = 1 - remaining / totalDuration;

        // Waiting / Countdown overlay
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        // Outer circular timer
        const centerX = width / 2;
        const centerY = height / 2 - 20;
        const radius = 64;

        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.15)';
        ctx.lineWidth = 6;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 6;
        ctx.stroke();

        // Seconds text
        const secRemaining = (remaining / 1000).toFixed(1);
        ctx.font = 'bold 36px monospace';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${secRemaining}s`, centerX, centerY);

        // Subtitle
        ctx.font = '700 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = '#9ca3af';
        ctx.fillText('WAITING FOR NEXT ROUND', centerX, centerY + 85);

        // Progress bar at bottom
        const barW = Math.min(360, width - 60);
        const barH = 6;
        const barX = (width - barW) / 2;
        const barY = centerY + 115;

        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW, barH, 3);
        ctx.fill();

        ctx.fillStyle = '#ef4444';
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW * (1 - progress), barH, 3);
        ctx.fill();

        ctx.restore();
      } else if (status === 'flying') {
        const elapsedSec = Math.max(0, (estimatedServerNow - currentRound.startTime) / 1000);
        const currentMultiplier = getMultiplierAtTime(elapsedSec);
        lastMultiplierRef.current = currentMultiplier;

        if (onMultiplierTick) {
          onMultiplierTick(currentMultiplier);
        }

        sound.updateEnginePitch(currentMultiplier);

        // Calculate flight trajectory
        // Max curve bounds
        const startX = 40;
        const startY = height - 50;
        const targetX = width - 90;
        const targetY = 80;

        // Progress normalized to visual window (logarithmic growth visual curve)
        const progressT = Math.min(1.0, elapsedSec / 12);
        const ease = 1 - Math.exp(-progressT * 2.2);

        const currentX = startX + (targetX - startX) * Math.min(0.95, ease * 1.05);
        const currentY = startY - (startY - targetY) * Math.pow(Math.min(1.0, ease), 1.4);

        // Control point for quadratic bezier curve
        const cpX = startX + (currentX - startX) * 0.4;
        const cpY = startY;

        // Fill area under curve
        const curveGrad = ctx.createLinearGradient(0, currentY, 0, height);
        curveGrad.addColorStop(0, 'rgba(239, 68, 68, 0.45)');
        curveGrad.addColorStop(0.5, 'rgba(220, 38, 38, 0.15)');
        curveGrad.addColorStop(1, 'rgba(239, 68, 68, 0.0)');

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(cpX, cpY, currentX, currentY);
        ctx.lineTo(currentX, startY);
        ctx.closePath();
        ctx.fillStyle = curveGrad;
        ctx.fill();

        // Stroke glowing flight path
        ctx.shadowColor = '#ef4444';
        ctx.shadowBlur = 15;
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(cpX, cpY, currentX, currentY);
        ctx.stroke();
        ctx.restore();

        // Jet pose: tangent of the curve, size scaled to the canvas, gentle hover bob
        const angle = Math.atan2(currentY - cpY, currentX - cpX) * 0.5 - 0.2;
        const jetScale = Math.max(0.75, Math.min(1.15, width / 720));
        const timeSec = performance.now() / 1000;
        const jetX = currentX;
        const jetY = currentY + Math.sin(timeSec * 3.2) * 1.6;

        // Exhaust: embers and fading vapor leaving the engine nozzle
        const nozzleX = jetX + Math.cos(angle) * (JET_NOZZLE_X - 4) * jetScale;
        const nozzleY = jetY + Math.sin(angle) * (JET_NOZZLE_X - 4) * jetScale;
        for (let p = 0; p < 3; p++) {
          const isVapor = Math.random() > 0.55;
          exhaustParticles.push({
            x: nozzleX,
            y: nozzleY,
            vx: -2.5 - Math.random() * 3.5,
            vy: 0.6 - Math.random() * 1.2,
            life: 0,
            maxLife: isVapor ? 30 + Math.random() * 20 : 14 + Math.random() * 12,
            color: isVapor ? '#cbd5e1' : Math.random() > 0.4 ? '#fb923c' : '#ef4444',
          });
        }

        // Render exhaust
        for (let i = exhaustParticles.length - 1; i >= 0; i--) {
          const ep = exhaustParticles[i];
          ep.x += ep.vx;
          ep.y += ep.vy;
          ep.life++;
          const alpha = 1 - ep.life / ep.maxLife;

          if (alpha <= 0) {
            exhaustParticles.splice(i, 1);
            continue;
          }

          ctx.save();
          ctx.fillStyle = ep.color;
          const isVapor = ep.color === '#cbd5e1';
          ctx.globalAlpha = isVapor ? alpha * 0.22 : alpha;
          ctx.beginPath();
          // Vapor puffs grow as they fade; embers shrink
          const r = isVapor ? 2 + (1 - alpha) * 7 : 2.4 * alpha;
          ctx.arc(ep.x, ep.y, r * jetScale, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Soft red glow under the jet
        ctx.save();
        const halo = ctx.createRadialGradient(jetX, jetY, 0, jetX, jetY, 60 * jetScale);
        halo.addColorStop(0, 'rgba(239, 68, 68, 0.22)');
        halo.addColorStop(1, 'rgba(239, 68, 68, 0)');
        ctx.fillStyle = halo;
        ctx.fillRect(jetX - 60 * jetScale, jetY - 60 * jetScale, 120 * jetScale, 120 * jetScale);
        ctx.restore();

        // Modern jet
        ctx.save();
        ctx.translate(jetX, jetY);
        ctx.rotate(angle);
        ctx.scale(jetScale, jetScale);
        drawJet(ctx, timeSec);
        ctx.restore();

        // Center Live Multiplier Counter (Responsive Font Size)
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const multFontSize = Math.round(Math.min(width * 0.19, height * 0.32, 72));
        ctx.font = `900 ${multFontSize}px "Inter", monospace, -apple-system, sans-serif`;

        // Subtle glow effect
        ctx.shadowColor = 'rgba(255, 255, 255, 0.5)';
        ctx.shadowBlur = 20;
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${currentMultiplier.toFixed(2)}x`, width / 2, height / 2 - 10);
        ctx.restore();
      } else if (status === 'crashed') {
        sound.stopEngineSound();

        const crashMult = currentRound.crashPoint ?? lastMultiplierRef.current ?? 1.0;

        // Crashed "FLEW AWAY" display (Responsive font size)
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const flewAwayLabelSize = Math.round(Math.min(width * 0.06, 22));
        ctx.font = `800 ${flewAwayLabelSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        ctx.fillStyle = '#ef4444';
        ctx.fillText('FLEW AWAY!', width / 2, height / 2 - Math.round(height * 0.12));

        const crashFontSize = Math.round(Math.min(width * 0.2, height * 0.34, 76));
        ctx.font = `900 ${crashFontSize}px "Inter", monospace, -apple-system, sans-serif`;
        ctx.shadowColor = 'rgba(239, 68, 68, 0.7)';
        ctx.shadowBlur = 25;
        ctx.fillStyle = '#ef4444';
        ctx.fillText(`${crashMult.toFixed(2)}x`, width / 2, height / 2 + Math.round(height * 0.1));

        ctx.restore();
      }

      animFrameRef.current = requestAnimationFrame(render);
    };

    animFrameRef.current = requestAnimationFrame(render);

    return () => {
      window.removeEventListener('resize', resize);
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
      }
    };
  }, []);

  return (
    <div className="relative w-full h-[220px] xs:h-[250px] sm:h-[350px] md:h-[400px] rounded-2xl overflow-hidden border border-zinc-800/90 bg-[#07090e] shadow-2xl touch-none select-none">
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
};
