// Separate from words.ts, so the browser never downloads the word list.
export const CATEGORIES = {
  "Przedmioty codziennego użytku": "🏠",
  "Sławne osoby": "🧑‍🎤",
  "Jedzenie i napoje": "🍕",
  "Zwierzęta": "🦁",
  "Marki i logo": "🏢",
  "Kolory i kształty": "🎨",
  "Kraje i miasta": "🌍",
  "Emocje i uczucia": "😊",
  "Hobby i aktywności": "🎯",
  "Kultura internetowa": "😂",
  "Kuchnia i gotowanie": "🍳",
  "Filmy i seriale": "🎬",
  "Muzyka i zespoły": "🎵",
  "Zawody": "👔",
  "Szkoła i edukacja": "📚",
  "Nauka i technologia": "🔬",
  "Sport": "⚽",
  "Superbohaterowie": "🦸",
  "Transport": "🚗",
  "Gry wideo": "🎮",
  "Pogoda i przyroda": "🌦️",
} as const;
export type Category = keyof typeof CATEGORIES;
export const ALL_CATEGORIES = Object.keys(CATEGORIES) as Category[];
