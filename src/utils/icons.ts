import type { ColorPalette } from "@/types/workbench";

const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
  : null;

export function projectIcon(value?: string): string {
  const text = value?.trim() || "📁";
  // 旧项目可能把名称的一部分存进了图标，显示时保留首个完整字符。
  if (segmenter) {
    for (const { segment } of segmenter.segment(text)) return segment;
  }
  return text.match(/^.(?:\p{Mark}|\p{Emoji_Modifier}|\u200d.)*/u)?.[0] || "📁";
}

export interface IconCategory {
  id: string;
  label: string;
  icons: string[];
}

export const ICON_CATEGORIES: IconCategory[] = [
  {
    id: "dev",
    label: "研发",
    icons: [
      "📁", "📂", "🧭", "🚀", "⛵", "💻",
      "🖥️", "⌨️", "🛠️", "⚙️", "🔧", "🔨",
      "📦", "🧱", "🏗️", "🔌", "🦀", "🐍",
      "🧰", "🔩", "🖱️", "💾", "💿", "🎮",
    ],
  },
  {
    id: "ai",
    label: "AI/数据",
    icons: [
      "🤖", "🧠", "⚡", "✨", "🔮", "🌌",
      "🛰️", "🔬", "📊", "🔢", "🧫", "🗄️",
      "🧮", "🕸️", "🔍", "💡", "🎯", "📡",
      "🧬", "⚛️", "🔭", "🧲", "💎", "🪐",
    ],
  },
  {
    id: "topic",
    label: "话题/设计",
    icons: [
      "💬", "🗨️", "📢", "📝", "📋", "📌",
      "📎", "🏷️", "🎨", "🎭", "🎬", "📱",
      "🌐", "🗺️", "📚", "📖", "🎓", "🧩",
      "📷", "🎵", "🎙️", "✏️", "📐", "🖌️",
    ],
  },
  {
    id: "ops",
    label: "运维/状态",
    icons: [
      "🛡️", "🔒", "🔑", "🐛", "🐞", "🚑",
      "🔥", "✅", "⚠️", "🚨", "⏱️", "⏰",
      "☁️", "🐳", "🐧", "🍎", "🧪", "🏆",
      "🚦", "🔔", "🧯", "🔋", "🔗", "🌍",
    ],
  },
  {
    id: "mood",
    label: "表情",
    icons: [
      "😀", "😄", "😂", "😊", "😇", "😍",
      "😎", "🤓", "🤔", "🫡", "🤩", "🥳",
      "😴", "😮", "😅", "😭", "😤", "🤯",
      "😈", "👻", "🤡", "🙈", "🥹", "🫠",
    ],
  },
  {
    id: "hands",
    label: "手势",
    icons: [
      "👍", "👎", "👏", "🙌", "🤝", "🙏",
      "💪", "✌️", "👌", "🫶", "👋", "🤞",
      "🤟", "👊", "✊", "🖐️", "👀", "👂",
      "👇", "👆", "👉", "👈", "✍️", "💅",
    ],
  },
  {
    id: "business",
    label: "办公",
    icons: [
      "💼", "🗂️", "🗃️", "📑", "📄", "📰",
      "📒", "📅", "📆", "🗓️", "⏳", "🕒",
      "📥", "📤", "✉️", "📬", "🖨️", "📠",
      "☎️", "📇", "🖊️", "🗒️", "🗑️", "📍",
    ],
  },
  {
    id: "finance",
    label: "金融投资",
    icons: [
      "📈", "📉", "💹", "🐂", "🐻", "🏦",
      "💰", "🪙", "💵", "💴", "💶", "💷",
      "💱", "💲", "💸", "🏧", "⚖️", "🏛️",
      "🏘️", "🏭", "🛢️", "⛏️", "🌾", "🧧",
    ],
  },
  {
    id: "shopping",
    label: "购物",
    icons: [
      "🛒", "🛍️", "🏪", "🏬", "💳", "🧾",
      "👛", "👜", "🎒", "👟", "👠", "👢",
      "👕", "👗", "🧥", "🧢", "🕶️", "⌚",
      "💍", "💄", "🧴", "🧸", "🚚", "🧺",
    ],
  },
  {
    id: "animals",
    label: "动物",
    icons: [
      "🐶", "🐱", "🐭", "🐹", "🐰", "🦊",
      "🦝", "🐼", "🐨", "🐯", "🦁", "🐮",
      "🐷", "🐸", "🐵", "🐔", "🦉", "🦄",
      "🐝", "🦋", "🐙", "🐬", "🦖", "🐢",
    ],
  },
  {
    id: "nature",
    label: "自然",
    icons: [
      "🌱", "🌿", "🍀", "🌵", "🌳", "🌴",
      "🍁", "🍄", "🌷", "🌹", "🌻", "🌸",
      "☀️", "🌙", "⭐", "🌈", "❄️", "🌊",
      "🌋", "🏔️", "🌅", "🌠", "💧", "🌪️",
    ],
  },
  {
    id: "food",
    label: "美食",
    icons: [
      "🍓", "🍇", "🍊", "🍋", "🍉", "🍑",
      "🍌", "🥑", "🥕", "🌽", "🥐", "🍞",
      "🍔", "🍟", "🍕", "🍜", "🍣", "🍱",
      "🍰", "🍩", "🍫", "☕", "🍵", "🧋",
    ],
  },
  {
    id: "travel",
    label: "旅行",
    icons: [
      "✈️", "🚁", "🚂", "🚄", "🚇", "🚌",
      "🚗", "🏎️", "🚲", "🛵", "🚢", "🛸",
      "🏠", "🏢", "🏰", "🗼", "🗽", "⛺",
      "🏝️", "🌉", "🎡", "🎢", "🧳", "🏕️",
    ],
  },
  {
    id: "fun",
    label: "文体",
    icons: [
      "⚽", "🏀", "🏈", "⚾", "🎾", "🏐",
      "🎱", "🏓", "🏸", "🛹", "🎿", "🏅",
      "🎲", "♟️", "🃏", "🎸", "🎹", "🎻",
      "🎧", "🎤", "🎪", "🎉", "🎁", "🎈",
    ],
  },
];

export interface ThemePaletteMeta {
  id: ColorPalette;
  name: string;
  swatch: string;
  desc: string;
}

export const THEME_PALETTES: ThemePaletteMeta[] = [
  {
    id: "ocean",
    name: "月光石蓝",
    swatch: "#2c5f96",
    desc: "静谧月光石蓝与柔和石板",
  },
  {
    id: "emerald",
    name: "松林翡翠",
    swatch: "#10a37f",
    desc: "自然极客森林绿与温润苔石",
  },
  {
    id: "amber",
    name: "琥珀暖砂",
    swatch: "#d97706",
    desc: "温润羊皮纸暖白与柔和暖炭",
  },
  {
    id: "rose",
    name: "樱雾玫瑰",
    swatch: "#e14d77",
    desc: "灵动珊瑚玫瑰与暮色灰紫",
  },
  {
    id: "violet",
    name: "星云紫晶",
    swatch: "#7c4dff",
    desc: "现代创意紫罗兰与星云灰蓝",
  },
  {
    id: "graphite",
    name: "极简石墨",
    swatch: "#52627a",
    desc: "克制工业银灰与钛金石板",
  },
  {
    id: "teal",
    name: "冰川青碧",
    swatch: "#0d9488",
    desc: "清透冰川湖青与冷杉雾白",
  },
  {
    id: "indigo",
    name: "深空靛蓝",
    swatch: "#4f46e5",
    desc: "现代极客靛青与星夜石板",
  },
  {
    id: "terracotta",
    name: "陶土赤霞",
    swatch: "#c45d3a",
    desc: "温润赤陶与亚麻暖白阅读底色",
  },
  {
    id: "sage",
    name: "竹影青苔",
    swatch: "#52754b",
    desc: "沉静东方竹青与柔和宣纸灰",
  },
];

export const BOT_AVATAR_COLOR_SWATCHES: readonly string[] = [
  "#4f8cff",
  "#2c5f96",
  "#10a37f",
  "#0d9488",
  "#52754b",
  "#4f46e5",
  "#7c4dff",
  "#e14d77",
  "#d97706",
  "#c45d3a",
  "#52627a",
  "#1e293b",
];

export function normalizeBotHexColor(raw?: string | null): string | null {
  const trimmed = (raw || "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  const short = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (short) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  }
  return null;
}
