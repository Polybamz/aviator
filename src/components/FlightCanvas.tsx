import React, { useEffect, useRef } from 'react';
import { getMultiplierAtTime } from '../lib/provably-fair.ts';
import { sound } from '../lib/sound.ts';
import type { RoundDoc } from '../types/game.ts';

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

        // Generate fiery jet exhaust particles
        for (let p = 0; p < 3; p++) {
          exhaustParticles.push({
            x: currentX - 15,
            y: currentY + 5,
            vx: -3 - Math.random() * 4,
            vy: 1 - Math.random() * 2,
            life: 0,
            maxLife: 20 + Math.random() * 15,
            color: Math.random() > 0.4 ? '#f59e0b' : '#ef4444',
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
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(ep.x, ep.y, 2.5 * alpha, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Tangent angle of curve for plane orientation
        const angle = Math.atan2(currentY - cpY, currentX - cpX) * 0.5 - 0.2;

        // Draw Stylized Red Aviator Jet
        ctx.save();
        ctx.translate(currentX, currentY);
        ctx.rotate(angle);

        // Jet fuselage
        ctx.shadowColor = '#f87171';
        ctx.shadowBlur = 10;
        ctx.fillStyle = '#dc2626';

        // Streamlined plane body
        ctx.beginPath();
        ctx.moveTo(35, 0); // Nose
        ctx.lineTo(-25, -12); // Left wing root
        ctx.lineTo(-35, -28); // Left wing tip
        ctx.lineTo(-22, -8);
        ctx.lineTo(-38, -6);
        ctx.lineTo(-44, -16); // Tail wing
        ctx.lineTo(-42, 0);
        ctx.lineTo(-44, 16);
        ctx.lineTo(-38, 6);
        ctx.lineTo(-22, 8);
        ctx.lineTo(-35, 28); // Right wing tip
        ctx.lineTo(-25, 12);
        ctx.closePath();
        ctx.fill();

        // Cockpit canopy glow
        ctx.fillStyle = '#67e8f9';
        ctx.beginPath();
        ctx.ellipse(8, 0, 10, 4, 0, 0, Math.PI * 2);
        ctx.fill();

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
