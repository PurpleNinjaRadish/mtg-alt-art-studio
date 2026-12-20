// Speak to the AI and have answers read aloud.
// Android app: Capacitor speech-recognition and text-to-speech plugins (the phone's own
// Google speech services). Browser: the Web Speech API where the browser has it (Chrome, Edge, Safari).
import { Capacitor } from '@capacitor/core';

const native = () => Capacitor.isNativePlatform();
let SR = null, TTS = null;
async function plugins() {
  if (!native()) return;
  if (!SR) SR = (await import('@capacitor-community/speech-recognition')).SpeechRecognition;
  if (!TTS) TTS = (await import('@capacitor-community/text-to-speech')).TextToSpeech;
}

export function canListen() {
  return native() || !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}

// Listen once and return what was said ('' if nothing).
export async function listen({ lang = 'en-US', onPartial } = {}) {
  await stopSpeaking();
  if (native()) {
    await plugins();
    const ok = await SR.available().then(r => r.available).catch(() => false);
    if (!ok) throw new Error('Speech recognition isn’t available on this phone (it needs the Google app / speech services).');
    const p = await SR.checkPermissions().catch(() => ({}));
    if (p.speechRecognition !== 'granted') {
      const r = await SR.requestPermissions();
      if (r.speechRecognition !== 'granted') throw new Error('Microphone permission was not given.');
    }
    const r = await SR.start({ language: lang, maxResults: 1, partialResults: false, popup: true, prompt: 'Ask the judge' });
    return (r?.matches?.[0] || '').trim();
  }
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec) throw new Error('This browser can’t take voice input. Try Chrome, or the Android app.');
  return new Promise((resolve, reject) => {
    const rec = new Rec();
    rec.lang = lang; rec.interimResults = !!onPartial; rec.maxAlternatives = 1; rec.continuous = false;
    let finalText = '';
    rec.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
      }
      onPartial?.(finalText + interim);
    };
    rec.onerror = e => (e.error === 'no-speech' ? resolve('') : reject(new Error('Voice input: ' + e.error)));
    rec.onend = () => resolve(finalText.trim());
    rec.start();
  });
}

// Plain text for speaking: drop markdown, links and rule-number clutter in brackets.
export function speakable(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_#>`]/g, '')
    .replace(/\{T\}/g, 'tap').replace(/\{Q\}/g, 'untap').replace(/\{([WUBRGC])\}/g, (m, c) => ({ W: ' white ', U: ' blue ', B: ' black ', R: ' red ', G: ' green ', C: ' colorless ' }[c]))
    .replace(/\{(\d+)\}/g, ' $1 ')
    .replace(/\n{2,}/g, '. ').replace(/\n/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

export async function speak(text, { lang = 'en-US', rate = 1 } = {}) {
  const t = speakable(text); if (!t) return;
  if (native()) { await plugins(); await TTS.stop().catch(() => {}); return TTS.speak({ text: t, lang, rate, pitch: 1, volume: 1, category: 'playback' }); }
  if (!window.speechSynthesis) return;
  speechSynthesis.cancel();
  return new Promise(res => {
    const u = new SpeechSynthesisUtterance(t); u.lang = lang; u.rate = rate; u.onend = res; u.onerror = res;
    speechSynthesis.speak(u);
  });
}
export async function stopSpeaking() {
  if (native()) { await plugins(); return TTS.stop().catch(() => {}); }
  window.speechSynthesis?.cancel();
}
