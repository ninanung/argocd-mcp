export interface RolloutForecast {
  /** What decides when users get the new version. Unlike the text it holds no times, so it can be compared later. */
  course: "unchanged" | "at once" | "as configured";
  text: string;
}
