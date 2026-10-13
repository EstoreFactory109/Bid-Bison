/**
 * The one place every feature's demo fixtures are pulled in.
 *
 * Imported for its side effects from the app root. A fixture module registers itself when it
 * is evaluated, so one that nothing imports registers nothing — and the screen then looks
 * broken in demo mode with no clue why. A single import list is a thing that can be reviewed;
 * a convention that each page imports its own is a thing that gets forgotten.
 *
 * Adding a screen to demo mode: write its fixtures beside the feature, call `registerDemo`
 * at module scope, and add one line here.
 */

import "../../modules/pages/autopilot/lib/demo";
import "../../modules/pages/history/lib/demo";
