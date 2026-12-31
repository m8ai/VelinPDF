/** Vorlesen über die Stimmen des Betriebssystems, Satz für Satz. */
import type { Tab } from "./tab.svelte.ts";
import { settings } from "./settings.svelte.ts";
import { lang } from "./i18n.ts";

/** Nicht jedes System-Webview bringt Sprachausgabe mit. */
export const canSpeak = "speechSynthesis" in window;
export const speech = $state({ active: false, paused: false });
let token = 0;

export function sentences(text: string, from = 0): [number, number][] {
  const out: [number, number][] = [];
  const re = /[^.!?…]+(?:[.!?…]+["”’»)]*(?=\s|$)|[.!?…]+|$)/gu;
  re.lastIndex = from;
  for (let m; (m = re.exec(text)) && m[0]; ) {
    let a = m.index;
    const b = a + m[0].length;
    while (a < b && /\s/.test(text[a])) a++;
    if (/[\p{L}\p{N}]/u.test(text.slice(a, b))) out.push([a, b]);
  }
  return out;
}

function say(text: string): Promise<void> {
  return new Promise((res) => {
    const u = new SpeechSynthesisUtterance(text.replace(/-\n(?=\p{Ll})/gu, "").replace(/\s+/g, " "));
    u.rate = settings.speechRate;
    const guess = /\b(der|die|und|ist|nicht|ein)\b/i.test(text) ? "de" : /\b(the|and|is|of|to)\b/i.test(text) ? "en" : lang();
    const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(guess));
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? guess;
    u.onend = u.onerror = () => res();
    speechSynthesis.speak(u);
  });
}

export async function speak(tab: Tab) {
  stopSpeech();
  const mine = ++token;
  speech.active = true;
  speech.paused = false;
  const sel = tab.selection?.ranges;
  const ranges = sel ?? [{ page: tab.page, from: 0, to: Infinity }];
  tab.viewer?.clearSelection();
  const readPage = async (page: number, from: number, to: number) => {
    const t = await tab.engine!.text(page);
    for (const [a, b] of sentences(t.text.slice(0, to), from)) {
      if (mine !== token) return;
      tab.viewer?.setSpoken({ page, from: a, to: b });
      if (tab.page !== page) tab.viewer?.goTo(page, { smooth: true });
      await say(t.text.slice(a, b));
    }
  };
  try {
    for (const r of ranges) await readPage(r.page, r.from, r.to);
    if (!sel) for (let p = tab.page + 1; p < tab.info!.pageCount && mine === token; p++) await readPage(p, 0, Infinity);
  } finally {
    if (mine === token) stopSpeech();
    tab.viewer?.setSpoken(null);
  }
}
export function pauseSpeech() {
  speech.paused = !speech.paused;
  if (speech.paused) speechSynthesis.pause();
  else speechSynthesis.resume();
}
export function stopSpeech() {
  token++;
  speech.active = false;
  if (canSpeak) speechSynthesis.cancel();
}
