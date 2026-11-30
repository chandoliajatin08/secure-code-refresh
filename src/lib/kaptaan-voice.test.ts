import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelSpeech, messageToSpeech, setVoiceEnabled, speakInvoice, speakText } from "./kaptaan-voice";

const speak = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
    getVoices: () => [], cancel: vi.fn(), resume: vi.fn(), speak,
  } });
  vi.stubGlobal("SpeechSynthesisUtterance", class { text: string; constructor(text: string) { this.text = text; } });
  speak.mockClear();
  setVoiceEnabled("test", false);
});
afterEach(() => { cancelSpeech(); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("Speech lifecycle", () => {
  it("explicit invoice replay works with automatic voice off", () => {
    speakInvoice({ kind: "invoice", intent: "sale_cash", shop_name: "Test", date: "2026-11-30", items: [], amount: 500 });
    vi.runAllTimers();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]?.[0].text).toContain("500 rupees");
  });
  it("automatic playback stays silent when voice is off", () => {
    speakText("Hello"); vi.runAllTimers(); expect(speak).not.toHaveBeenCalled();
  });
  it("turning voice off cancels pending playback", () => {
    setVoiceEnabled("test", true); speakText("Hello"); setVoiceEnabled("test", false);
    vi.runAllTimers(); expect(speak).not.toHaveBeenCalled();
  });
  it("never narrates internal structured tags", () => {
    expect(messageToSpeech('⟪READY_ONDC⟫{"rows":[]}')).toBeNull();
  });
});