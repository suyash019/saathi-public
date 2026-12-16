// Adapt: alternatives when an outing falls through. Mount <ChoiceCards pid taskId /> from the assistant
// answer or the Today page; <ShowChild /> is the full-screen picture choice on its own.
export { ChoiceCards, ShowChild, useAlternatives, default } from "./ChoiceCards";
export type { ChoiceCardsProps } from "./ChoiceCards";
export type { Alternatives, AltOption, AltExcluded, ChooseResult, Transit } from "./types";
