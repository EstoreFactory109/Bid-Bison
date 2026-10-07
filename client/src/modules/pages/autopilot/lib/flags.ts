/**
 * What the Autopilot page is allowed to show yet.
 *
 * One constant per thing that is built but not released, so turning something on is a
 * one-line change in a file that lists everything in that state — rather than a hunt through
 * components for the tab that was commented out.
 */

/**
 * Day parting, on the History and Plans tabs.
 *
 * HIDDEN, so the rest of this work can go to main while it is still unfinished. Autopilot
 * does not generate day-parting schedules at all yet: that needs several weeks of hourly data
 * before a schedule can be worked out, and the collection has only just started. Until it
 * does, the tab would show a seller's own hand-made schedules under a heading that says
 * "what the AI changed", which is a claim we have not earned.
 *
 * The SERVER side stays on deliberately — the nightly rollup keeps summarising day-parting
 * weeks the whole time this is false. Switching the tab on later then shows a full history
 * rather than one that begins on the day someone flipped a flag.
 */
export const SHOW_DAYPARTING = false;
