// Only bundled SVGs can supply markup. Synced notes store a name and an
// optional palette override, e.g. "fish:teal". Bare names use their own colour.
const drawings = import.meta.glob<string>([
  "/node_modules/@phosphor-icons/core/assets/duotone/{file-text,notebook,folder,archive,list-checks,calendar,bookmark,lightbulb}-duotone.svg",
  "/node_modules/@phosphor-icons/core/assets/duotone/{house,coffee,heart,flower,sun,cloud,plant,tree,mountains,fish,cat,paw-print}-duotone.svg",
  "/node_modules/@phosphor-icons/core/assets/duotone/{megaphone,images,camera,film-slate,palette,headphones,microphone,pen-nib,book-open,books}-duotone.svg",
  "/node_modules/@phosphor-icons/core/assets/duotone/{rocket-launch,game-controller,dice-five,map-trifold,globe,city,airplane,flag,medal,trophy,target}-duotone.svg",
  "/node_modules/@phosphor-icons/core/assets/duotone/{briefcase,chart-bar,trend-up,wallet,shopping-cart,package,users,chat-circle-dots,envelope,clock}-duotone.svg",
  "/node_modules/@phosphor-icons/core/assets/duotone/{code,terminal,bug,cpu,robot,brain,shield,lock-key,wrench,blueprint,number-square-one,number-square-two}-duotone.svg",
  "./sigils/*.svg",
], { query: "?raw", import: "default", eager: true, exhaustive: true });

const markup = new Map<string, string>();
const duotone: string[] = [];
for (const [path, svg] of Object.entries(drawings)) {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/(-duotone)?\.svg$/, "");
  markup.set(name, svg);
  if (path.endsWith("-duotone.svg")) duotone.push(name);
}

// Preserve icons from the earlier library without rewriting any cards.
const aliases = new Map(Object.entries({
  mercury: "quicksilver", "🏙️": "city", "1️⃣": "number-square-one", "2️⃣": "number-square-two",
  "💬": "chat-circle-dots", "🎖️": "medal", "🛡️": "shield", "🔐": "lock-key", "🎬": "film-slate",
}));

export const ICON_COLORS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const;
type IconColor = typeof ICON_COLORS[number];
const colors = new Map<string, IconColor>();
const groups: Record<IconColor, string> = {
  gray: "archive terminal wrench gear iron silver lead tin anvil",
  red: "heart flag target bug bookmark fire torii",
  orange: "megaphone rocket-launch coffee cat package sun paw-print copper candle",
  yellow: "lightbulb folder medal trophy wallet star bolt key gold",
  green: "list-checks plant tree map-trifold trend-up shopping-cart leaf earth",
  teal: "fish chat-circle-dots globe mountains game-controller code flask anchor compass",
  blue: "file-text house images city airplane chart-bar envelope blueprint shield lock-key cloud water",
  purple: "notebook film-slate headphones books dice-five cpu robot briefcase users moon gem music",
  pink: "flower palette camera microphone pen-nib book-open brain calendar neko",
};
for (const color of ICON_COLORS) {
  for (const name of groups[color].split(" ")) colors.set(name, color);
}

const featured = ["file-text", "notebook", "folder", "list-checks", "calendar", "bookmark", "archive",
  "lightbulb", "rocket-launch", "heart", "plant", "fish", "megaphone", "game-controller"];
export const NOTE_ICONS = [...new Set([...featured, ...duotone, ...markup.keys()])];

export function readIcon(value: string | null | undefined) {
  if (!value) return null;
  const [key = "", override, extra] = value.split(":");
  const name = aliases.get(key) ?? key;
  if (!markup.has(name) || extra !== undefined) return null;
  const color = ICON_COLORS.find((c) => c === override);
  if (override !== undefined && !color) return null;
  return { name, color };
}

export const hasSigil = (value: string | null | undefined) => readIcon(value) !== null;

export function Sigil({ name, size = 18, className }: { name: string | null | undefined; size?: number; className?: string }) {
  const icon = readIcon(name);
  const color = icon && (icon.color ?? colors.get(icon.name) ?? "blue");
  return (
    <span
      aria-hidden
      className={className ? `sigil ${className}` : "sigil"}
      style={{ width: size, height: size, color: color ? `var(--icon-${color})` : undefined }}
      dangerouslySetInnerHTML={{ __html: markup.get(icon?.name ?? "file-text")! }}
    />
  );
}
