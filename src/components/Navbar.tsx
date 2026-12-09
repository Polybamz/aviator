import React, { useState } from 'react';
import {
  ShieldCheck,
  Volume2,
  VolumeX,
  Settings,
  Crown,
  LogOut,
  LogIn,
  User as UserIcon,
  Wallet,
  Plus,
  Lock,
  Menu,
  X,
  ArrowDownLeft,
} from 'lucide-react';
import { sound } from '../lib/sound.ts';
import type { UserProfile } from '../types/game.ts';
import { formatMoney } from '../lib/currency.ts';

interface NavbarProps {
  user: UserProfile | null;
  activePlayMode: 'real' | 'demo';
  onTogglePlayMode: (mode: 'real' | 'demo') => void;
  onOpenWallet: () => void;
  onOpenProvablyFair: () => void;
  onOpenResponsibleGaming: () => void;
  onOpenAdmin: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  user,
  activePlayMode,
  onTogglePlayMode,
  onOpenWallet,
  onOpenProvablyFair,
  onOpenResponsibleGaming,
  onOpenAdmin,
  onOpenAuth,
  onLogout,
}) => {
  const [isMuted, setIsMuted] = useState<boolean>(sound.getMuted());
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState<boolean>(false);

  const handleToggleMute = () => {
    const muted = sound.toggleMute();
    setIsMuted(muted);
  };

  const handleModeSwitch = (targetMode: 'real' | 'demo') => {
    if (!user) {
      onOpenAuth();
      return;
    }
    onTogglePlayMode(targetMode);
  };

  // Real cash is strictly false if user is not logged in
  const isRealActive = user !== null && activePlayMode === 'real';

  const currentDisplayBalance = user
    ? isRealActive
      ? user.balance
      : user.demoBalance
    : 0;

  return (
    <>
      <header className="w-full bg-[#0a0d14]/95 border-b border-zinc-800/80 px-3 sm:px-4 py-2.5 sm:py-3 backdrop-blur-md sticky top-0 z-40 select-none">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-2 sm:gap-3">
          {/* Brand / Logo */}
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br from-red-500 to-rose-700 flex items-center justify-center text-white shadow-lg shadow-red-500/30 transform -rotate-12">
                <svg className="w-4 h-4 sm:w-5 sm:h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
                </svg>
              </div>
              {/* Wordmark hidden on mobile to free space; the plane logo stays */}
              <div className="hidden sm:block">
                <span className="font-black text-lg sm:text-xl tracking-tight text-white flex items-center gap-1">
                  AVIATOR
                  <span className="text-[9px] uppercase font-black px-1 py-0.5 rounded bg-red-600/30 text-red-400 border border-red-500/40 hidden xs:inline">
                    CRASH
                  </span>
                </span>
                <span className="text-[9px] text-zinc-400 hidden md:block tracking-wide">
                  MOMO • ORANGE MONEY • CRYPTO
                </span>
              </div>
            </div>

            {/* Mode Switcher Pill (Responsive) */}
            <div className="flex items-center bg-zinc-950 p-0.5 rounded-xl border border-zinc-800 text-[11px] sm:text-xs font-bold">
              <button
                type="button"
                onClick={() => handleModeSwitch('real')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg transition flex items-center gap-1 cursor-pointer active:scale-95 ${
                  isRealActive
                    ? 'bg-emerald-600 text-white shadow-sm font-black'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {!user ? (
                  <Lock className="w-2.5 h-2.5 sm:w-3 sm:h-3 text-zinc-500" />
                ) : (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                )}
                <span>Real</span>
              </button>
              <button
                type="button"
                onClick={() => handleModeSwitch('demo')}
                className={`px-2 sm:px-2.5 py-1 rounded-lg transition flex items-center gap-1 cursor-pointer active:scale-95 ${
                  !isRealActive
                    ? 'bg-amber-600 text-white shadow-sm font-black'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                <span>Demo</span>
              </button>
            </div>
          </div>

          {/* Right Action Bar */}
          <div className="flex items-center gap-1.5 sm:gap-2.5">
            {/* Desktop Provably Fair Button */}
            <button
              type="button"
              onClick={() => {
                if (!user) onOpenAuth();
                else onOpenProvablyFair();
              }}
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-700/80 text-xs font-bold text-zinc-300 hover:text-white hover:border-zinc-500 transition cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <span>Provably Fair</span>
            </button>

            {/* Sound Toggle (Desktop) */}
            <button
              type="button"
              onClick={handleToggleMute}
              title={isMuted ? 'Unmute Sound' : 'Mute Sound'}
              className="hidden sm:flex p-2 rounded-xl bg-zinc-900 border border-zinc-700/80 text-zinc-400 hover:text-white hover:border-zinc-500 transition text-sm cursor-pointer"
            >
              {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>

            {/* Balance / Cashier Pill (Only when logged in) */}
            {user ? (
              <button
                type="button"
                onClick={onOpenWallet}
                className="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl bg-gradient-to-r from-zinc-900 to-zinc-950 border border-zinc-700 hover:border-zinc-500 shadow-sm transition active:scale-95 cursor-pointer touch-manipulation"
              >
                <Wallet className="w-4 h-4 text-emerald-400 hidden xs:block" />
                <div className="text-right">
                  <span className="text-[8px] sm:text-[9px] text-zinc-400 uppercase font-extrabold block leading-none">
                    {isRealActive ? 'Real' : 'Demo'}
                  </span>
                  <span
                    className={`font-mono font-black text-xs sm:text-sm leading-tight block ${
                      isRealActive ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {formatMoney(currentDisplayBalance, user.currency)}
                  </span>
                </div>
                <span className="p-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-black text-xs flex items-center justify-center">
                  <Plus className="w-3 h-3 stroke-[3]" />
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 font-black text-white text-xs shadow-md shadow-red-600/30 transition active:scale-95 cursor-pointer whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Login / Register</span>
              </button>
            )}

            {/* Desktop Auth / Profile controls */}
            {user ? (
              <div className="hidden sm:flex items-center gap-2">
                <div className="hidden lg:flex items-center gap-1.5 px-2.5 py-1.5 bg-zinc-900 border border-zinc-800 rounded-xl text-xs">
                  <UserIcon className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="font-bold text-zinc-200 truncate max-w-[100px]">
                    {user.displayName}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={onOpenResponsibleGaming}
                  title="Responsible Gaming Limits"
                  className="p-2 rounded-xl bg-zinc-900 border border-zinc-700/80 text-zinc-400 hover:text-white transition cursor-pointer"
                >
                  <Settings className="w-4 h-4" />
                </button>

                {user.role === 'admin' && (
                  <button
                    type="button"
                    onClick={onOpenAdmin}
                    title="Operator Dashboard"
                    className="p-2 rounded-xl bg-purple-950/60 border border-purple-600/60 text-purple-300 hover:text-white transition cursor-pointer"
                  >
                    <Crown className="w-4 h-4" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={onLogout}
                  title="Sign Out"
                  className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-red-400 hover:border-red-900 transition cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : null}

            {/* Mobile Hamburger Menu Toggle Button */}
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="sm:hidden p-2 rounded-xl bg-zinc-900 border border-zinc-700/80 text-zinc-300 hover:text-white active:scale-95 transition cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Drawer / Slide-Over Menu */}
      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-50 sm:hidden flex flex-col justify-end bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div
            className="w-full bg-zinc-900 border-t border-zinc-700/80 rounded-t-3xl p-5 shadow-2xl flex flex-col gap-4 max-h-[85vh] overflow-y-auto pb-safe animate-in slide-in-from-bottom duration-250"
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-red-600 flex items-center justify-center text-white">
                  <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                    <path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z" />
                  </svg>
                </div>
                <div>
                  <span className="font-black text-white text-base block">Aviator Crash</span>
                  <span className="text-[10px] text-zinc-400">Mobile Navigation & Account</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileMenuOpen(false)}
                className="p-2 rounded-xl bg-zinc-800 text-zinc-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* User Profile Card or Guest Banner */}
            {user ? (
              <div className="p-3.5 bg-zinc-950 border border-zinc-800 rounded-2xl flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-bold">
                    <UserIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="font-bold text-white text-sm block">{user.displayName}</span>
                    <span className="text-xs text-zinc-400 font-mono">{user.phone || user.email}</span>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] uppercase font-bold bg-emerald-950 text-emerald-400 border border-emerald-800">
                  {user.kycStatus}
                </span>
              </div>
            ) : (
              <div className="p-3.5 bg-gradient-to-r from-red-950/60 to-zinc-950 border border-red-500/30 rounded-2xl flex items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-white text-sm block">Sign In Required</span>
                  <span className="text-xs text-zinc-400">Create an account or log in to access Aviator Crash</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                    onOpenAuth();
                  }}
                  className="px-3 py-1.5 rounded-xl bg-red-600 font-bold text-white text-xs shadow-md shadow-red-600/30 active:scale-95 shrink-0"
                >
                  Login / Sign Up
                </button>
              </div>
            )}

            {/* Quick Action Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  if (!user) onOpenAuth();
                  else onOpenWallet();
                }}
                className="p-3 rounded-2xl bg-zinc-800/80 border border-zinc-700/60 flex items-center gap-2.5 text-left active:scale-98 transition"
              >
                <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400">
                  <ArrowDownLeft className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">Cashier</span>
                  <span className="text-[10px] text-zinc-400">Deposit & Payout</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  if (!user) onOpenAuth();
                  else onOpenProvablyFair();
                }}
                className="p-3 rounded-2xl bg-zinc-800/80 border border-zinc-700/60 flex items-center gap-2.5 text-left active:scale-98 transition"
              >
                <div className="p-2 rounded-xl bg-blue-500/20 text-blue-400">
                  <ShieldCheck className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">Provably Fair</span>
                  <span className="text-[10px] text-zinc-400">Verify SHA-256</span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  if (!user) onOpenAuth();
                  else onOpenResponsibleGaming();
                }}
                className="p-3 rounded-2xl bg-zinc-800/80 border border-zinc-700/60 flex items-center gap-2.5 text-left active:scale-98 transition"
              >
                <div className="p-2 rounded-xl bg-purple-500/20 text-purple-400">
                  <Settings className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">Limits & Safety</span>
                  <span className="text-[10px] text-zinc-400">Daily Loss/Deposit</span>
                </div>
              </button>

              <button
                type="button"
                onClick={handleToggleMute}
                className="p-3 rounded-2xl bg-zinc-800/80 border border-zinc-700/60 flex items-center gap-2.5 text-left active:scale-98 transition"
              >
                <div className="p-2 rounded-xl bg-amber-500/20 text-amber-400">
                  {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </div>
                <div>
                  <span className="text-xs font-bold text-white block">Game Sound</span>
                  <span className="text-[10px] text-zinc-400">{isMuted ? 'Muted' : 'Enabled'}</span>
                </div>
              </button>
            </div>

            {/* Operator Admin Button (if admin) */}
            {user?.role === 'admin' && (
              <button
                type="button"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  onOpenAdmin();
                }}
                className="w-full p-3 rounded-2xl bg-purple-950/60 border border-purple-600/60 flex items-center justify-between text-purple-300 active:scale-98 transition"
              >
                <div className="flex items-center gap-2">
                  <Crown className="w-4 h-4 text-purple-400" />
                  <span className="text-xs font-bold">Operator Dashboard</span>
                </div>
                <span className="text-[10px] text-purple-400">Admin Control</span>
              </button>
            )}

            {/* Sign Out Button (when logged in) */}
            {user && (
              <button
                type="button"
                onClick={() => {
                  setIsMobileMenuOpen(false);
                  onLogout();
                }}
                className="w-full p-3 rounded-2xl bg-zinc-950 border border-zinc-800 hover:border-red-900 text-zinc-400 hover:text-red-400 flex items-center justify-center gap-2 font-bold text-xs active:scale-98 transition"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
};

