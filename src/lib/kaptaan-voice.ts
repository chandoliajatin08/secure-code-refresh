// Kaptaan ki awaaz — browser speechSynthesis + Web Audio beeps.
// Zero deps. Respects a per-user localStorage toggle.

import { useEffect, useState } from "react";
import {
  CONFIRM_TAG,
  NEED_PHONE_TAG,
  INVOICE_TAG,
  ONB_DAYS_TAG,
  ONB_MINSTOCK_TAG,
  decodeConfirm,
  decodeInvoice,
  type InvoicePayload,
} from "@/lib/kaptaan-ai";
import {
  GALLA_TAG,
  DAYCLOSE_PROMPT_TAG,
  STOCK_CHECK_TAG,
  decodeStockCheck,
  DAYCLOSE_PROMPT_TEXT,
  GALLA_QUESTION,
} from "@/lib/kaptaan-agent";
import { IMAGE_TAG, BULK_TAG, decodeBulk } from "@/lib/kaptaan-vision";
import { formatINR } from "@/lib/utils";

// ─── Toggle (localStorage per user) ────────────────────────────────
const KEY_PREFIX = "kaptaan_voice_";
const EVENT = "kaptaan_voice_changed";

// Module-level runtime flag so free functions (speak/beep) can gate silently
// without needing the userId at every call site (e.g. invoice replay button).
let __voiceRuntime = false;

export function voiceKey(userId: string) {
  return `${KEY_PREFIX}${userId}`;
}

export function getVoiceEnabled(userId: string): boolean {
  if (typeof window === "undefined" || !userId) return false;
  try {
    return window.localStorage.getItem(voiceKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function setVoiceEnabled(userId: string, on: boolean) {
  if (typeof window === "undefined" || !userId) return;
  try {
    window.localStorage.setItem(voiceKey(userId), on ? "1" : "0");
    window.dispatchEvent(new CustomEvent(EVENT, { detail: { userId, on } }));
  } catch {
    /* ignore */
  }
  __voiceRuntime = on;
  if (!on) cancelSpeech();
}

export function useVoiceEnabled(
  userId: string | null | undefined,
): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (!userId) {
      __voiceRuntime = false;
      setOn(false);
      return;
    }
    const initial = getVoiceEnabled(userId);
    __voiceRuntime = initial;
    setOn(initial);

    const onStorage = (e: StorageEvent) => {
      if (e.key === voiceKey(userId)) {
        const v = e.newValue === "1";
        __voiceRuntime = v;
        setOn(v);
        if (!v) cancelSpeech();
      }
    };
    const onCustom = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d && d.userId === userId) {
        __voiceRuntime = !!d.on;
        setOn(!!d.on);
        if (!d.on) cancelSpeech();
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(EVENT, onCustom as EventListener);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(EVENT, onCustom as EventListener);
    };
  }, [userId]);

  const set = (v: boolean) => {
    if (!userId) return;
    setVoiceEnabled(userId, v);
    setOn(v);
  };
  return [on, set];
}

// ─── Speech ────────────────────────────────────────────────────────
let voicesCache: SpeechSynthesisVoice[] = [];
let pendingSpeechTimer: ReturnType<typeof setTimeout> | undefined;
let speechRevision = 0;

function loadVoices(): SpeechSynthesisVoice[] {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return [];
  const v = window.speechSynthesis.getVoices();
  if (v.length) voicesCache = v;
  return voicesCache;
}

function pickVoice(text: string): SpeechSynthesisVoice | null {
  const v = loadVoices();
  if (!v.length) return null;
  const preferred = /[\u0900-\u097f]/.test(text) ? "hi-in" : "en-in";
  return (
    v.find((x) => x.lang?.toLowerCase() === preferred) ||
    v.find((x) => x.lang?.toLowerCase() === "hi-in") ||
    v.find((x) => x.lang?.toLowerCase().startsWith("hi")) ||
    v.find((x) => x.lang?.toLowerCase() === "en-in") ||
    v.find((x) => x.lang?.toLowerCase().startsWith("en-in")) ||
    v[0] ||
    null
  );
}

export function cancelSpeech() {
  speechRevision += 1;
  if (pendingSpeechTimer) clearTimeout(pendingSpeechTimer);
  pendingSpeechTimer = undefined;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* ignore */
  }
}

/** Speak a cleaned string. Gated by the runtime toggle. */
export function speakText(text: string, force = false) {
  if (!__voiceRuntime && !force) return;
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const clean = stripForSpeech(text);
  if (!clean) return;
  cancelSpeech();
  const revision = speechRevision;
  const play = () => {
    if (revision !== speechRevision || (!__voiceRuntime && !force)) return;
    try {
    const u = new SpeechSynthesisUtterance(clean);
    const voice = pickVoice(clean);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    } else {
      u.lang = /[\u0900-\u097f]/.test(clean) ? "hi-IN" : "en-IN";
    }
    u.rate = 1.0;
    u.pitch = 1.0;
    window.speechSynthesis.resume();
    window.speechSynthesis.speak(u);
    } catch { /* Browser speech is unavailable. */ }
  };
  // Some browsers load voices asynchronously; also defer after cancel to avoid lost speech.
  pendingSpeechTimer = setTimeout(play, loadVoices().length ? 50 : 300);
}

const EMOJI_RE = /\p{Extended_Pictographic}/gu;

export function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(EMOJI_RE, "")
    .replace(/[⟪⟫]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Convert a raw kaptaan message (possibly tagged JSON) into a short
 * speakable human sentence. Returns null when it should stay silent
 * (e.g. image bubbles, onboarding pending-state carriers).
 */
export function messageToSpeech(text: string): string | null {
  if (!text) return null;
  if (text.startsWith(IMAGE_TAG)) return null;

  if (text.startsWith(CONFIRM_TAG)) {
    const p = decodeConfirm(text);
    return p?.reply ? stripForSpeech(p.reply) : null;
  }
  if (text.startsWith(NEED_PHONE_TAG)) {
    return "Naya customer hai — phone number bolo";
  }
  if (text.startsWith(INVOICE_TAG)) {
    const inv = decodeInvoice(text);
    return inv ? invoiceSpeech(inv) : null;
  }
  if (text.startsWith(GALLA_TAG)) {
    return stripForSpeech(GALLA_QUESTION);
  }
  if (text.startsWith(DAYCLOSE_PROMPT_TAG)) {
    return stripForSpeech(DAYCLOSE_PROMPT_TEXT);
  }
  if (text.startsWith(STOCK_CHECK_TAG)) {
    const p = decodeStockCheck(text);
    return p?.question ? stripForSpeech(p.question) : null;
  }
  if (text.startsWith(BULK_TAG)) {
    const b = decodeBulk(text);
    if (!b) return null;
    const n = b.rows.length;
    return `Photo se ${n} entries mili — check karke confirm karo`;
  }
  if (text.startsWith(ONB_DAYS_TAG) || text.startsWith(ONB_MINSTOCK_TAG)) {
    return null;
  }
  if (text.startsWith("⟪")) return null;
  return stripForSpeech(text);
}

export function invoiceSpeech(inv: InvoicePayload): string {
  const who = inv.customer_name || inv.shop_name || "Bill";
  const total = String(Math.round(inv.amount));
  const mode =
    inv.intent === "udhaar" ? "udhaar"
      : inv.intent === "sale_upi" ? "UPI"
      : "cash";
  const status =
    inv.intent === "udhaar"
      ? `udhaar baaki ${String(Math.round(inv.new_balance ?? inv.amount))} rupees`
      : `paid ${mode}`;
  // formatINR unused directly to keep the spoken form simple/number-first
  void formatINR;
  return `${who} ka bill — total ${total} rupees, ${status}`;
}

export function speakInvoice(inv: InvoicePayload) {
  // An explicit replay action must work even when automatic narration is off.
  speakText(invoiceSpeech(inv), true);
}

// ─── Web Audio beeps ───────────────────────────────────────────────
let audioCtx: AudioContext | null = null;

function ctx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AC =
    (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  if (!audioCtx) {
    try {
      audioCtx = new AC();
    } catch {
      return null;
    }
  }
  if (audioCtx && audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function tone(freqStart: number, freqEnd: number, dur: number, gain = 0.06) {
  const c = ctx();
  if (!c) return;
  try {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(freqStart, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(
      Math.max(1, freqEnd),
      c.currentTime + dur,
    );
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.linearRampToValueAtTime(gain, c.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + dur);
    o.connect(g).connect(c.destination);
    o.start();
    o.stop(c.currentTime + dur + 0.02);
  } catch {
    /* ignore */
  }
}

export function beepStart() {
  if (!__voiceRuntime) return;
  tone(440, 880, 0.12);
}
export function beepStop() {
  if (!__voiceRuntime) return;
  tone(660, 330, 0.12);
}
export function beepDing() {
  if (!__voiceRuntime) return;
  tone(880, 1320, 0.08, 0.05);
  setTimeout(() => tone(1320, 1760, 0.1, 0.05), 90);
}
