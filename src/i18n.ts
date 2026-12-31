import { settings } from "./settings.svelte.ts";

const system = navigator.language.toLowerCase().startsWith("de") ? "de" : "en";
export const lang = () => (settings.language === "auto" ? system : settings.language);
/** Beide Sprachen stehen direkt an der Verwendungsstelle. */
export const L = (de: string, en: string) => (lang() === "de" ? de : en);
