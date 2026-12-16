import { Bath, BookOpen, Bus, CalendarDays, Dumbbell, GraduationCap, Palette, Phone, Pill, Store, Stethoscope, Trees, Utensils, Video, type LucideIcon } from "lucide-react";
import type { Category } from "../schedule/types";

// Title hints are presentation only. Never derive task permissions or clinical status from them.
const hints: [RegExp, LucideIcon, string][] = [
  [/\b(video call|zoom|facetime|telehealth)\b/i, Video, "slate"],
  [/\b(call|phone)\b/i, Phone, "peach"],
  [/\b(pharmacy|refill|drugstore)\b/i, Store, "peach"],
  [/\b(car park|park the car|park and ride)\b/i, CalendarDays, "blue"],
  [/\b(park|playground|picnic|hike)\b/i, Trees, "mint"],
  [/\b(art|painting|crafts?|drawing)\b/i, Palette, "slate"],
  [/\b(library|reading|story ?time)\b/i, BookOpen, "mint"],
  [/\b(bus|pickup|pick up|drop.off)\b/i, Bus, "blue"],
  [/\b(bath|shower)\b/i, Bath, "blue"],
  [/\b(stretches|exercise|workout)\b/i, Dumbbell, "slate"],
  [/\b(breakfast|lunch|dinner|snack|meal)\b/i, Utensils, "blue"],
  [/\b(school|class|teacher)\b/i, GraduationCap, "blue"],
];
function look(title: string, category: Category): [LucideIcon, string] {
  if (category === "medication") return [Pill, "rose"];
  if (category === "meal") return [Utensils, "peach"];
  for (const [pattern, icon, tone] of hints) if (pattern.test(title)) return [icon, tone];
  if (["appointment", "therapy", "monitoring"].includes(category)) return [Stethoscope, "slate"];
  return [CalendarDays, "mint"];
}

export function EventIcon({ title, category }: { title: string; category: Category }) {
  const [Icon, tone] = look(title, category);
  return <span className={`pd-tile ${tone}`}><Icon size={20} aria-hidden/></span>;
}
